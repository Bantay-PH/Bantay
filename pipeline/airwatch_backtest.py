"""Two checks behind the air page's volcanic gas watch (run once: python -m pipeline air-test).

1. Does the wind say where a volcano's gas goes? PHIVOLCS bulletins record the direction each
   plume drifted. For every such observation since mid-2022 this compares it with a weather
   model's wind above the volcano at several heights (Open-Meteo historical forecasts), and
   reports how often the wind pointed within 45 degrees of the observed drift. The height that
   agrees best for each volcano is the one the live watch uses. The yardstick is the volcano's
   own most common drift direction, used every day: the wind has to beat that to be worth showing.

2. Does the air-quality model see vog? PHIVOLCS noted vog at Taal in 126 bulletins. This reads
   the Copernicus model's sulfur dioxide and fine particles for Taal's grid square on those days
   and on all other days. If the two look the same, the model map cannot be used to show vog,
   and the page must say so.

Bulletins dated D describe the 24 hours before; plumes are judged by eye, so the wind is the
average over the daylight hours (06:00 to 18:00) of the day before.
"""
from __future__ import annotations

import json
import re
from datetime import date, timedelta

import numpy as np
import pandas as pd

from .config import PROCESSED, WEB_DATA
from .http import PoliteSession
from .volcanoes import MONITORED

HIST = "https://historical-forecast-api.open-meteo.com/v1/forecast"
AIR = "https://air-quality-api.open-meteo.com/v1/air-quality"
START = "2022-06-01"                       # pressure-level winds are archived from 2022
AIR_START = "2022-08-01"                   # the air-quality archive begins here
LEVELS = ["10m", "925hPa", "850hPa", "800hPa", "700hPa"]
OUT = PROCESSED / "airwatch_backtest.json"

POINTS = ["north", "north-northeast", "northeast", "east-northeast", "east", "east-southeast", "southeast", "south-southeast",
          "south", "south-southwest", "southwest", "west-southwest", "west", "west-northwest", "northwest", "north-northwest"]
BEARING = {name: i * 22.5 for i, name in enumerate(POINTS)}
_DIR = re.compile("|".join(sorted((p.replace("-", "[- ]?") for p in POINTS), key=len, reverse=True)))


def drift_bearings(text: str) -> list[float]:
    """Every compass direction named in a bulletin's plume line, as bearings the plume moved toward."""
    if not isinstance(text, str) or "drift" not in text.lower():
        return []
    out = []
    for m in _DIR.finditer(text.lower().replace("soutwest", "southwest")):
        key = re.sub(r"[- ]", "", m.group(0))
        name = next(p for p in POINTS if p.replace("-", "") == key)
        if BEARING[name] not in out:
            out.append(BEARING[name])
    return out


def ang(a: float, b: float) -> float:
    return abs((a - b + 180) % 360 - 180)


def _winds(http: PoliteSession, lat: float, lon: float, end: str) -> pd.DataFrame:
    """Hourly wind at each height, as the bearing it blows toward and its speed, by local time."""
    frames = []
    y0, y1 = int(START[:4]), int(end[:4])
    for y in range(y0, y1 + 1):
        a, b = max(START, f"{y}-01-01"), min(end, f"{y}-12-31")
        r = http.get(HIST, params={
            "latitude": lat, "longitude": lon, "start_date": a, "end_date": b, "timezone": "Asia/Manila",
            "hourly": ",".join(f"wind_{k}_{lv}" for lv in LEVELS for k in ("speed", "direction"))})
        r.raise_for_status()
        frames.append(pd.DataFrame(r.json()["hourly"]))
    return pd.concat(frames, ignore_index=True)


def _daytime_wind(w: pd.DataFrame) -> pd.DataFrame:
    """Vector-mean wind over 06:00 to 18:00 of each day: one bearing (toward) and speed per height."""
    w = w.copy()
    w["day"] = w["time"].str[:10]
    hour = w["time"].str[11:13].astype(int)
    w = w[(hour >= 6) & (hour <= 18)]
    out = {}
    for lv in LEVELS:
        sp, dr = w[f"wind_speed_{lv}"].astype(float), np.radians(w[f"wind_direction_{lv}"].astype(float))
        u = (-sp * np.sin(dr)).groupby(w["day"]).mean()      # eastward part of where the air goes
        v = (-sp * np.cos(dr)).groupby(w["day"]).mean()
        out[f"toward_{lv}"] = (np.degrees(np.arctan2(u, v)) + 360) % 360
        out[f"speed_{lv}"] = np.hypot(u, v)
    return pd.DataFrame(out)


def drift_check(daily: pd.DataFrame) -> tuple[dict, dict[str, pd.DataFrame]]:
    http = PoliteSession(rate_per_sec=1 / 3, timeout=120)
    http.session.headers.update({"Accept": "application/json"})
    end = (date.today() - timedelta(days=3)).isoformat()
    res, hourly = {}, {}
    for v in MONITORED:
        d = daily[(daily["volcano"] == v.name) & (daily["date"] >= START) & (daily["date"] <= end)].drop_duplicates("date")
        obs = [(row.date, drift_bearings(row.plume_text)) for row in d.itertuples() if drift_bearings(row.plume_text)]
        if len(obs) < 60:
            continue
        hourly[v.slug] = _winds(http, v.lat, v.lon, end)
        wind = _daytime_wind(hourly[v.slug])
        rows = []
        for day, bearings in obs:
            prev = (date.fromisoformat(day) - timedelta(days=1)).isoformat()
            if prev in wind.index and not wind.loc[prev].isna().any():
                rows.append((bearings, wind.loc[prev]))
        # the yardstick: the single direction this volcano's plume drifts toward most often
        firsts = pd.Series([b[0] for b, _ in rows])
        usual = float(firsts.mode().iloc[0])
        levels = {}
        for lv in LEVELS:
            diffs = np.array([min(ang(w[f"toward_{lv}"], b) for b in bearings) for bearings, w in rows])
            levels[lv] = {"within45": round(float((diffs <= 45).mean()), 3), "within22": round(float((diffs <= 22.5).mean()), 3),
                          "medianDiff": round(float(np.median(diffs)), 1)}
        base = np.array([min(ang(usual, b) for b in bearings) for bearings, _ in rows])
        best = max(LEVELS, key=lambda lv: levels[lv]["within45"])
        res[v.slug] = {"name": v.name, "elevation": v.elevation_m, "days": len(rows), "from": obs[0][0], "to": obs[-1][0],
                       "levels": levels, "best": best,
                       "usualDrift": POINTS[int(usual / 22.5)], "usualWithin45": round(float((base <= 45).mean()), 3)}
        print(f"{v.name:8s} {len(rows):5d} days | " + " ".join(f"{lv} {levels[lv]['within45']:.0%}" for lv in LEVELS)
              + f" | always '{res[v.slug]['usualDrift']}' {res[v.slug]['usualWithin45']:.0%} | best {best}")
    return res, hourly


VOG_FLUX, VOG_WIND = 1000, 8          # the rule the live watch uses (external_airwatch.py)


def vog_weather(daily: pd.DataFrame, hourly: pd.DataFrame) -> dict | None:
    """What the weather was like on the days PHIVOLCS reported vog at Taal, and how a simple rule
    (a lot of gas, little wind) would have done: how often such days had vog, and how many of
    the vog days it would have flagged."""
    d = daily[(daily["volcano"] == "Taal") & (daily["date"] > START)].drop_duplicates("date").copy()
    text = d["so2_text"].fillna("") + " " + d["plume_text"].fillna("")
    d["vog"] = text.str.contains(r"\bvog\b", case=False)
    last = d.loc[d["vog"], "date"].max()
    if not isinstance(last, str):
        return None
    d = d[d["date"] <= last]
    wind = hourly.assign(day=hourly["time"].str[:10]).groupby("day")["wind_speed_10m"].mean()
    d["obsDay"] = [(date.fromisoformat(x) - timedelta(days=1)).isoformat() for x in d["date"]]
    d = d.join(wind.rename("wind"), on="obsDay").dropna(subset=["wind", "so2_tpd"])
    vog, rest = d[d["vog"]], d[~d["vog"]]
    flagged = d[(d["so2_tpd"] >= VOG_FLUX) & (d["wind"] <= VOG_WIND)]
    out = {"from": d["date"].min(), "to": last, "days": int(len(d)), "vogDays": int(len(vog)),
           "windOnVogDays": {"median": round(float(vog["wind"].median()), 1), "upperQuarter": round(float(vog["wind"].quantile(0.75)), 1)},
           "windOnOtherDays": {"median": round(float(rest["wind"].median()), 1)},
           "rule": {"flux": VOG_FLUX, "wind": VOG_WIND, "flaggedDays": int(len(flagged)), "shareOfDays": round(len(flagged) / len(d), 3),
                    "vogOnFlagged": round(float(flagged["vog"].mean()), 3), "vogDaysCaught": round(float(flagged["vog"].sum() / max(1, len(vog))), 3),
                    "vogOnAllDays": round(float(d["vog"].mean()), 3)}}
    r = out["rule"]
    print(f"vog weather: wind {out['windOnVogDays']['median']} km/h on vog days vs {out['windOnOtherDays']['median']} on others | "
          f"rule flags {r['shareOfDays']:.0%} of days, vog on {r['vogOnFlagged']:.0%} of them, catches {r['vogDaysCaught']:.0%} of vog days")
    return out


def vog_check(daily: pd.DataFrame) -> dict | None:
    taal = next(v for v in MONITORED if v.slug == "taal")
    d = daily[(daily["volcano"] == "Taal") & (daily["date"] >= AIR_START)].drop_duplicates("date").copy()
    text = d["so2_text"].fillna("") + " " + d["plume_text"].fillna("")
    d["vog"] = text.str.contains(r"\bvog\b", case=False)
    last = d.loc[d["vog"], "date"].max()
    if not isinstance(last, str):
        return None
    d = d[d["date"] <= last]                       # the bulletins stopped noting vog after this; later days are unknown
    http = PoliteSession(rate_per_sec=1 / 3, timeout=120)
    frames = []
    for y in range(int(AIR_START[:4]), int(last[:4]) + 1):
        r = http.get(AIR, params={"latitude": taal.lat, "longitude": taal.lon, "timezone": "Asia/Manila",
                                  "start_date": max(AIR_START, f"{y}-01-01"), "end_date": min(last, f"{y}-12-31"),
                                  "hourly": "sulphur_dioxide,pm2_5"})
        r.raise_for_status()
        frames.append(pd.DataFrame(r.json()["hourly"]))
    h = pd.concat(frames, ignore_index=True)
    h["day"] = h["time"].str[:10]
    model = h.groupby("day")[["sulphur_dioxide", "pm2_5"]].mean()
    # a bulletin dated D reports the day before
    d["obsDay"] = [(date.fromisoformat(x) - timedelta(days=1)).isoformat() for x in d["date"]]
    d = d.join(model, on="obsDay").dropna(subset=["sulphur_dioxide", "pm2_5"])
    vog, rest = d[d["vog"]], d[~d["vog"]]
    out = {"from": AIR_START, "to": last, "vogDays": int(len(vog)), "otherDays": int(len(rest))}
    for col, key in (("sulphur_dioxide", "so2"), ("pm2_5", "pm25")):
        hi = float(d[col].quantile(0.75))
        out[key] = {"vogMedian": round(float(vog[col].median()), 1), "otherMedian": round(float(rest[col].median()), 1),
                    "vogAboveUpperQuarter": round(float((vog[col] > hi).mean()), 3)}
    out["so2Flux"] = {"vogMedian": round(float(vog["so2_tpd"].median())), "otherMedian": round(float(rest["so2_tpd"].median()))}
    print(f"vog check: {len(vog)} vog days vs {len(rest)} others | model SO2 {out['so2']} | model PM2.5 {out['pm25']}")
    return out


def vog_history(daily: pd.DataFrame) -> dict:
    """What the bulletins themselves say about vog at Taal, over the whole record."""
    t = daily[daily["volcano"] == "Taal"].drop_duplicates("date").copy()
    text = t["so2_text"].fillna("") + " " + t["plume_text"].fillna("")
    t["vog"] = text.str.contains(r"\bvog\b", case=False)
    vog = t[t["vog"]]
    by_month = vog["date"].str[:7].value_counts().sort_index()
    cal = [0] * 12
    for d in vog["date"]:
        cal[int(d[5:7]) - 1] += 1
    flux = t["so2_tpd"]
    return {"bulletins": int(len(t)), "vogDays": int(len(vog)), "from": t["date"].min(), "lastVog": vog["date"].max(),
            "byMonth": [[k, int(n)] for k, n in by_month.items()], "byCalendarMonth": cal,
            "fluxOnVogDays": {"p10": round(float(vog["so2_tpd"].quantile(0.1))), "median": round(float(vog["so2_tpd"].median()))},
            "fluxOtherDaysMedian": round(float(t.loc[~t["vog"], "so2_tpd"].median())),
            "above1000": {"days": int((flux >= 1000).sum()), "withVog": int(((flux >= 1000) & t["vog"]).sum()),
                          "shareOfVogDays": round(float((vog["so2_tpd"] >= 1000).mean()), 3)}}


def drift_rose(daily: pd.DataFrame) -> dict:
    """For each volcano and each of the 16 compass directions: the share of bulletins (of those that
    recorded a drift) in which the plume went within 45 degrees of that direction. A town's bearing
    from the volcano then says how often the plume has headed its way."""
    out = {}
    for v in MONITORED:
        d = daily[daily["volcano"] == v.name].drop_duplicates("date")
        obs = [b for b in (drift_bearings(x) for x in d["plume_text"]) if b]
        if len(obs) < 60:
            continue
        out[v.slug] = {"bulletins": len(obs), "from": d["date"].min(),
                       "toward": [round(sum(1 for b in obs if min(ang(i * 22.5, x) for x in b) <= 45) / len(obs), 3) for i in range(16)]}
    return out


def run() -> dict:
    daily = pd.read_csv(PROCESSED / "daily.csv", low_memory=False)
    drift, hourly = drift_check(daily)
    out = {"source": "PHIVOLCS bulletins; Open-Meteo historical forecasts (winds); Copernicus CAMS global via Open-Meteo (air quality)",
           "drift": drift, "vogWeather": vog_weather(daily, hourly["taal"]) if "taal" in hourly else None,
           "vog": vog_check(daily), "vogHistory": vog_history(daily), "driftRose": drift_rose(daily)}
    OUT.write_text(json.dumps(out, indent=1))
    return out


def best_levels() -> dict[str, str]:
    """The wind height that matched each volcano's observed drift best, for the live watch."""
    if not OUT.exists():
        return {}
    return {slug: r["best"] for slug, r in json.loads(OUT.read_text()).get("drift", {}).items()}


def export() -> None:
    if not OUT.exists():
        raise FileNotFoundError(OUT)
    dest = WEB_DATA / "air" / "backtest.json"
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_text(json.dumps(json.loads(OUT.read_text()), separators=(",", ":")))

