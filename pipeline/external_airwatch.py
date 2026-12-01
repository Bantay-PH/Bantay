"""Live air watch: fine-particle haze across the country, fires seen from space, and where the
wind is carrying volcanic gas.

Three parts, each refreshed on its own clock and kept from the last good run when a source fails:

air    PM2.5 (fine particles) from the Copernicus atmosphere model (CAMS global, about 45 km
       squares), read through Open-Meteo's air-quality API for yesterday, today and four days
       ahead. Stored as each day's average and its worst hour for every model square near land.
       The model runs twice a day, so this is fetched at most every 11.5 hours. Open-Meteo's free
       tier is for non-commercial use; CAMS data itself is free to use with credit.
       A 45 km square cannot see one street or one city district: it shows regional haze. Street
       level air in a big city is usually worse than its square's average.

fires  Heat detections of the last 7 days from the VIIRS instruments on NOAA-20 and NOAA-21
       (NASA FIRMS, 375 m pixels). A detection is anything hot enough: grass and forest fires,
       burning fields and dumps, some industrial flares, and lava. Detections within 6 km of an
       active volcano are tagged as volcanic heat, not fire. Low-confidence pixels are dropped.

gas    For every volcano PHIVOLCS measures sulfur dioxide at: the latest output, the plume drift
       the bulletin reported, and the wind above the volcano for today and the next two days,
       with the towns inside a 45 degree wedge downwind. The wind height used for each volcano
       is the one that matched PHIVOLCS's observed drift best (airwatch_backtest.py: within 45
       degrees on 75 to 90% of days). For Taal, calm days with a lot of gas are flagged, because
       that is when vog has been reported (same file).

This is a watch built from models and satellites, not a measurement at your door and not an
official advisory: DENR-EMB publishes the official air quality index, PHIVOLCS the vog advisories.
"""
from __future__ import annotations

import csv
import io
import json
import math
from datetime import datetime, timedelta, timezone

import numpy as np
import pandas as pd

from .config import PROCESSED, RAW, WEB_DATA
from .http import PoliteSession
from .volcanoes import MONITORED, VOLCANOES

AIR = "https://air-quality-api.open-meteo.com/v1/air-quality"
FORECAST = "https://api.open-meteo.com/v1/forecast"
FIRMS = "https://firms.modaps.eosdis.nasa.gov/data/active_fire"
FIRMS_FILES = [("noaa-20-viirs-c2", "J1_VIIRS_C2"), ("noaa-21-viirs-c2", "J2_VIIRS_C2"), ("suomi-npp-viirs-c2", "SUOMI_VIIRS_C2")]
OUT = PROCESSED / "airwatch.json"
LOG_DIR = RAW / "airwatch"

STEP = 0.4                              # the model's grid: nodes sit on multiples of 0.4 degrees
NEAR_LAND = 0.6                         # sample nodes this close (degrees) to a town
PAST_DAYS, AHEAD_DAYS = 1, 5            # yesterday + today and four more days
AIR_REFRESH_HOURS = 11.5
# PM2.5, micrograms per cubic metre, 24-hour average: DENR's air quality index bands (DAO 2020-14)
DENR_PM25 = [25, 35, 45, 55, 90]
WHO_PM25 = 15                           # WHO 2021 guideline for a 24-hour average
MAP_EDGES = [10, 15, 25, 35]            # haze bands filled on the map; strokes are added from DENR's unhealthy bands (35 up)

VOLCANO_KM = 6                          # heat this close to an active volcano is volcanic
GAS_MAX_AGE_DAYS = 30                   # ignore SO2 measurements older than this
WEDGE_DEG, WEDGE_KM = 45, 40            # towns downwind: inside this angle either side, out to this far
CALM_KMH, CALM_KM = 5, 15               # below this the wind has no clear direction: gas stays close by
from .airwatch_backtest import VOG_FLUX, VOG_WIND  # noqa: E402  Taal: the gas output and daily mean wind that have gone with vog


def _munis() -> list[tuple[int, str, str, float, float]]:
    rows = json.loads((WEB_DATA / "admin" / "munis.json").read_text())["rows"]
    return [(r[0], r[1], r[2], r[3], r[4]) for r in rows if r[3] is not None and r[4] is not None]


def km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    a = math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(math.radians(lon2 - lon1) / 2) ** 2
    return 6371 * 2 * math.asin(math.sqrt(a))


def bearing(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    p1, p2, dl = math.radians(lat1), math.radians(lat2), math.radians(lon2 - lon1)
    return (math.degrees(math.atan2(math.sin(dl) * math.cos(p2), math.cos(p1) * math.sin(p2) - math.sin(p1) * math.cos(p2) * math.cos(dl))) + 360) % 360


# ---------------------------------------------------------------- air: the model's PM2.5

def _grid_box(munis) -> tuple[int, int, int, int]:
    lat = np.array([m[3] for m in munis]); lon = np.array([m[4] for m in munis])
    return (math.floor(lat.min() / STEP) - 1, math.ceil(lat.max() / STEP) + 1, math.floor(lon.min() / STEP) - 1, math.ceil(lon.max() / STEP) + 1)


def _air(http: PoliteSession, munis) -> dict:
    i0, i1, j0, j1 = _grid_box(munis)
    h, w = i1 - i0 + 1, j1 - j0 + 1
    lat = np.array([m[3] for m in munis]); lon = np.array([m[4] for m in munis])
    k = math.cos(math.radians(12.5))
    nodes = []                                                    # (row from the north, column, lat, lon)
    for r in range(h):
        la = (i1 - r) * STEP
        for c in range(w):
            lo = (j0 + c) * STEP
            if (((lat - la) ** 2 + ((lon - lo) * k) ** 2).min()) ** 0.5 <= NEAR_LAND:
                nodes.append((r, c, la, lo))
    days: list[str] = []
    mean = np.full((PAST_DAYS + AHEAD_DAYS, h * w), -1.0)
    peak = np.full((PAST_DAYS + AHEAD_DAYS, h * w), -1.0)
    for i in range(0, len(nodes), 100):
        batch = nodes[i:i + 100]
        r = http.get(AIR, params={
            "latitude": ",".join(f"{n[2]:.1f}" for n in batch), "longitude": ",".join(f"{n[3]:.1f}" for n in batch),
            "hourly": "pm2_5", "past_days": PAST_DAYS, "forecast_days": AHEAD_DAYS, "timezone": "Asia/Manila"})
        r.raise_for_status()
        body = r.json()
        body = body if isinstance(body, list) else [body]
        if len(body) != len(batch):
            raise RuntimeError(f"Open-Meteo returned {len(body)} locations for {len(batch)} requested")
        for (row, col, _, _), loc in zip(batch, body):
            t, v = loc["hourly"]["time"], loc["hourly"]["pm2_5"]
            by: dict[str, list[float]] = {}
            for when, x in zip(t, v):
                if x is not None:
                    by.setdefault(when[:10], []).append(float(x))
            days = days or sorted({when[:10] for when in t})
            for d, day in enumerate(days[:PAST_DAYS + AHEAD_DAYS]):
                vals = by.get(day, [])
                if len(vals) >= 18:                               # a day needs most of its hours to count
                    mean[d, row * w + col] = sum(vals) / len(vals)
                    peak[d, row * w + col] = max(vals)
    days = days[:PAST_DAYS + AHEAD_DAYS]
    have = [d for d in range(len(days)) if (mean[d] >= 0).sum() >= 0.9 * len(nodes)]
    if PAST_DAYS not in have:
        raise RuntimeError("the air-quality model returned no values for today")
    days, mean, peak = [days[d] for d in have], mean[have], peak[have]
    enc = lambda a: np.where(a < 0, -1, np.round(a)).astype(int).tolist()  # noqa: E731
    return {
        "generatedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "source": "Copernicus Atmosphere Monitoring Service (CAMS) global forecast, via Open-Meteo",
        "days": days, "today": have.index(PAST_DAYS),
        "denr": DENR_PM25, "who": WHO_PM25, "edges": MAP_EDGES, "nodes": len(nodes),
        "grid": {"west": (j0 - 0.5) * STEP, "east": (j1 + 0.5) * STEP, "south": (i0 - 0.5) * STEP, "north": (i1 + 0.5) * STEP,
                 "step": STEP, "width": w, "height": h, "mean": enc(mean), "peak": enc(peak)},
    }


# ---------------------------------------------------------------- fires: heat seen from space

def _fires(http: PoliteSession) -> dict:
    import shapely
    from shapely.geometry import shape

    from .external_admin import DIR
    feats = json.loads((DIR / "PHL-ADM3_simplified.geojson").read_text())["features"]
    geoms = [shape(f["geometry"]).buffer(0) if f.get("geometry") else shapely.Polygon() for f in feats]
    tree = shapely.STRtree(geoms)
    known = {m[0] for m in _munis()}

    rows, sats = [], []
    for folder, name in FIRMS_FILES:
        r = http.get(f"{FIRMS}/{folder}/csv/{name}_SouthEast_Asia_7d.csv")
        r.raise_for_status()
        got = list(csv.DictReader(io.StringIO(r.text)))
        if got:
            sats.append(name.split("_")[0])
            rows += got
    if not rows:
        raise RuntimeError("NASA FIRMS returned no detections for South-East Asia")

    out, seen = [], set()
    for x in rows:
        try:
            lat, lon = float(x["latitude"]), float(x["longitude"])
        except (KeyError, ValueError):
            continue
        if not (4.4 <= lat <= 21.3 and 116.5 <= lon <= 127.2) or str(x.get("confidence", "")).lower().startswith("l"):
            continue
        hit = tree.query(shapely.Point(lon, lat), predicate="intersects")
        mid = int(hit[0]) + 1 if len(hit) else 0
        if mid not in known:
            continue                                              # sea, or another country
        when = f"{x['acq_date']}T{str(x['acq_time']).zfill(4)[:2]}:{str(x['acq_time']).zfill(4)[2:]}Z"
        key = (round(lat, 3), round(lon, 3), when)
        if key in seen:
            continue
        seen.add(key)
        near = min(((km(lat, lon, v.lat, v.lon), v.slug) for v in VOLCANOES), default=(1e9, ""))
        frp = float(x.get("frp") or 0)
        # [lat, lon, time (UTC), fire radiative power MW, high confidence, night, town id, volcano slug or ""]
        out.append([round(lat, 4), round(lon, 4), when, round(frp, 1), int(str(x.get("confidence", "")).lower().startswith("h")),
                    int(x.get("daynight") == "N"), mid, near[1] if near[0] <= VOLCANO_KM else ""])
    out.sort(key=lambda r: r[2], reverse=True)
    return {"generatedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "source": "NASA FIRMS, VIIRS 375 m active fire detections (" + ", ".join(sats) + "), last 7 days",
            "fields": ["lat", "lon", "time", "frpMW", "highConfidence", "night", "town", "volcano"],
            "volcanoKm": VOLCANO_KM, "points": out}


# ---------------------------------------------------------------- gas: volcanic sulfur dioxide and the wind

def _level(slug: str, elevation: float, best: dict[str, str]) -> str:
    return best.get(slug) or ("10m" if elevation < 800 else "925hPa" if elevation < 1800 else "800hPa")


def _gas(http: PoliteSession, munis) -> dict:
    from .airwatch_backtest import best_levels, drift_bearings, POINTS
    daily = pd.read_csv(PROCESSED / "daily.csv", low_memory=False)
    best = best_levels()
    today = datetime.now(timezone(timedelta(hours=8))).date()
    out = []
    for v in MONITORED:
        d = daily[daily["volcano"] == v.name].sort_values("date")
        d = d[d["so2_tpd"].notna()]
        if d.empty:
            continue
        last = d.iloc[-1]
        so2_date = str(last["so2_date"]) if isinstance(last["so2_date"], str) else str(last["date"])
        if (today - datetime.fromisoformat(so2_date[:10]).date()).days > GAS_MAX_AGE_DAYS:
            continue
        level = _level(v.slug, v.elevation_m, best)
        r = http.get(FORECAST, params={
            "latitude": v.lat, "longitude": v.lon, "timezone": "Asia/Manila", "forecast_days": 3,
            "hourly": ",".join(dict.fromkeys([f"wind_speed_{level}", f"wind_direction_{level}", "wind_speed_10m"]))})
        r.raise_for_status()
        h = pd.DataFrame(r.json()["hourly"])
        h["day"] = h["time"].str[:10]
        hour = h["time"].str[11:13].astype(int)
        days = []
        for day, g in h.groupby("day"):
            lit = g[(hour[g.index] >= 6) & (hour[g.index] <= 18)]
            sp, dr = lit[f"wind_speed_{level}"].astype(float), np.radians(lit[f"wind_direction_{level}"].astype(float))
            u, w = float((-sp * np.sin(dr)).mean()), float((-sp * np.cos(dr)).mean())
            speed, toward = math.hypot(u, w), (math.degrees(math.atan2(u, w)) + 360) % 360
            calm = speed < CALM_KMH
            towns = []
            for mid, _, _, la, lo in munis:
                dist = km(v.lat, v.lon, la, lo)
                if calm:
                    if dist <= CALM_KM:
                        towns.append((dist, mid))
                elif dist <= WEDGE_KM and abs((bearing(v.lat, v.lon, la, lo) - toward + 180) % 360 - 180) <= WEDGE_DEG:
                    towns.append((dist, mid))
            towns.sort()
            days.append({"date": day, "toward": round(toward), "towardName": POINTS[int(((toward + 11.25) % 360) / 22.5)],
                         "speed": round(speed, 1), "calm": calm, "surfaceWind": round(float(g["wind_speed_10m"].astype(float).mean()), 1),
                         "towns": [[mid, round(dist)] for dist, mid in towns]})
        flux = float(last["so2_tpd"])
        typical = float(daily.loc[daily["volcano"] == v.name, "so2_tpd"].median())
        text = f"{last.get('so2_text') or ''} {last.get('plume_text') or ''}"
        out.append({
            "slug": v.slug, "name": v.name, "lat": v.lat, "lon": v.lon, "elevation": v.elevation_m,
            "so2": round(flux), "so2Date": so2_date[:10], "bulletinDate": str(last["date"]),
            "typical": round(typical),                    # this volcano's median output over every bulletin since 2021
            "plume": last.get("plume_text") if isinstance(last.get("plume_text"), str) else None,
            "observedDrift": [POINTS[int(b / 22.5)] for b in drift_bearings(last.get("plume_text"))],
            "vogReported": "vog" in text.lower(),
            "windLevel": level, "days": days,
            # Taal only: the conditions under which PHIVOLCS has reported vog (see airwatch_backtest.py)
            "vogWatch": ([{"date": x["date"], "favourable": flux >= VOG_FLUX and x["surfaceWind"] <= VOG_WIND} for x in days]
                         if v.slug == "taal" else None),
        })
    out.sort(key=lambda g: -g["so2"])
    return {"generatedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "source": "PHIVOLCS bulletins (sulfur dioxide, plume drift); Open-Meteo forecast (wind)",
            "wedgeDeg": WEDGE_DEG, "wedgeKm": WEDGE_KM, "calmKmh": CALM_KMH, "calmKm": CALM_KM,
            "vogFlux": VOG_FLUX, "vogWind": VOG_WIND, "volcanoes": out}


# ---------------------------------------------------------------- run

def fetch(force: bool = False) -> dict:
    old = json.loads(OUT.read_text()) if OUT.exists() else {}
    munis = _munis()
    http = PoliteSession(rate_per_sec=1 / 4, timeout=90)
    http.session.headers.update({"Accept": "application/json, text/csv;q=0.9, */*;q=0.5"})
    out, failed = dict(old), []

    age = None
    if old.get("air"):
        age = (datetime.now(timezone.utc) - datetime.fromisoformat(old["air"]["generatedAt"])).total_seconds() / 3600
    if force or age is None or age >= AIR_REFRESH_HOURS:
        try:
            out["air"] = _air(http, munis)
            a = out["air"]
            t = a["today"]
            vals = [x for x in a["grid"]["mean"][t] if x >= 0]
            print(f"air watch: {a['nodes']} model squares, {a['days'][0]} to {a['days'][-1]}; today's PM2.5 "
                  f"median {sorted(vals)[len(vals) // 2]}, highest {max(vals)} ug/m3")
            LOG_DIR.mkdir(parents=True, exist_ok=True)
            with (LOG_DIR / f"{a['generatedAt'][:7]}.jsonl").open("a") as f:   # so forecasts can be checked later
                f.write(json.dumps({"t": a["generatedAt"], "days": a["days"], "max": [max(d) for d in a["grid"]["mean"]]},
                                   separators=(",", ":")) + "\n")
        except Exception as e:
            failed.append(f"air quality model: {e!r}")
    else:
        print(f"air watch: model grid fetched {age:.1f} h ago, still fresh (refreshes every {AIR_REFRESH_HOURS} h)")

    for key, fn, label in (("fires", lambda: _fires(http), "fire detections"), ("gas", lambda: _gas(http, munis), "volcanic gas")):
        try:
            out[key] = fn()
        except Exception as e:
            failed.append(f"{label}: {e!r}")
    if out.get("fires"):
        p = out["fires"]["points"]
        print(f"air watch: {len(p)} heat detections on land in 7 days ({sum(1 for x in p if x[7])} volcanic)")
    for g in (out.get("gas") or {}).get("volcanoes", []):
        d = g["days"][0]
        print(f"air watch: {g['name']} SO2 {g['so2']} t/day ({g['so2Date']}); wind at {g['windLevel']} toward {d['towardName']} "
              f"{d['speed']} km/h{' (calm)' if d['calm'] else ''}; {len(d['towns'])} towns downwind")

    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(out, separators=(",", ":")))
    if failed:
        raise RuntimeError("; ".join(failed))                    # the parts that worked are already saved
    return out


def export() -> None:
    """Copy the latest watch to the website (kept as is when a run fails: the page shows its age)."""
    if not OUT.exists():
        raise FileNotFoundError(OUT)
    dest = WEB_DATA / "air" / "watch.json"
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_text(OUT.read_text())
