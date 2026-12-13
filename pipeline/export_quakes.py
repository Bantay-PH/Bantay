"""Export the earthquake layer for the website (web/public/data/quakes/)."""
from __future__ import annotations

import json
import shutil
from datetime import datetime, timezone

import numpy as np
import pandas as pd

from .textclean import clean_strings
from .config import PROCESSED, WEB_DATA

EPOCH = pd.Timestamp("2018-01-01", tz="UTC")


def _write(path, obj) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(clean_strings(obj), ensure_ascii=False, separators=(",", ":"), allow_nan=False, default=str))


def _f(x, nd=3):
    return None if x is None or (isinstance(x, float) and not np.isfinite(x)) else round(float(x), nd)


def _km(lat0, lon0, lat, lon):
    la0, la, dlo = np.radians(lat0), np.radians(lat), np.radians(lon - lon0)
    a = np.sin((la - la0) / 2) ** 2 + np.cos(la0) * np.cos(la) * np.sin(dlo / 2) ** 2
    return 2 * 6371 * np.arcsin(np.sqrt(a))


def _enrich_sequence(seq: dict, q: pd.DataFrame) -> dict:
    """Aftershock zone, weekly aftershock counts and nearest town for a live sequence."""
    rupture = 10 ** (-3.22 + 0.69 * seq["mag"])  # Wells & Coppersmith (1994) rupture length, km
    radius = float(np.clip(rupture, 30, 150))
    t0 = pd.Timestamp(seq["time"]).tz_convert("UTC") if pd.Timestamp(seq["time"]).tzinfo else pd.Timestamp(seq["time"], tz="UTC")
    tq = q["t"] if q["t"].dt.tz is not None else q["t"].dt.tz_localize("UTC")
    near = (_km(seq["lat"], seq["lon"], q["lat"].to_numpy(), q["lon"].to_numpy()) <= radius) & (tq > t0 + pd.Timedelta(minutes=1)).to_numpy()
    a = q[near & (q["mag"] >= 3.0).to_numpy()]
    weeks = max(1, int((tq.max() - t0).total_seconds() // (7 * 86400)))  # complete weeks only
    wk = ((tq[a.index] - t0).dt.total_seconds() // (7 * 86400)).astype(int)
    weekly = np.bincount(wk[wk < weeks], minlength=weeks)[:weeks][-26:]
    seq.update({
        "radiusKm": round(radius), "aftershocks": int(len(a)), "largestAftershock": _f(a["mag"].max(), 1) if len(a) else None,
        "weekly": weekly.astype(int).tolist(), "lastWeek": int(weekly[-1]) if len(weekly) else 0,
    })
    pl = PROCESSED / "ph_places.csv"
    if pl.exists():
        c = pd.read_csv(pl)
        c = c[c["population"] >= 10000]
        d = _km(seq["lat"], seq["lon"], c["lat"].to_numpy(), c["lon"].to_numpy())
        i = int(np.argmin(d))
        prov = c.iloc[i]["province"]
        seq["near"] = {"name": c.iloc[i]["name"], "province": prov.replace("Province of ", "") if isinstance(prov, str) else None, "km": round(float(d[i]))}
    return seq


def export(min_mag: float = 2.5) -> None:
    out = WEB_DATA / "quakes"
    q = pd.read_csv(PROCESSED / "phivolcs_quakes.csv")
    q["t"] = pd.to_datetime(q["time_utc"], utc=True)
    q = q.sort_values("t")
    cat = q[q["mag"] >= min_mag]
    days = ((cat["t"] - EPOCH).dt.total_seconds() / 86400).round(2)
    _write(out / "catalog.json", {
        "epoch": EPOCH.isoformat(), "minMag": min_mag, "count": int(len(cat)),
        "t": days.tolist(), "lat": cat["lat"].round(3).tolist(), "lon": cat["lon"].round(3).tolist(),
        "depth": cat["depth_km"].round(0).astype(int).tolist(), "mag": cat["mag"].round(1).tolist(),
    })

    now = q["t"].max()
    recent = q[(q["t"] >= now - pd.Timedelta(days=7)) & (q["mag"] >= 4.0)].sort_values("t", ascending=False)
    sig = q[q["mag"] >= 6.0].sort_values("t", ascending=False)
    ev = lambda r: {"time": r["t"].isoformat(), "pht": r["time_pht"], "lat": r["lat"], "lon": r["lon"],  # noqa: E731
                    "depth": r["depth_km"], "mag": r["mag"], "place": r["location"]}
    monthly = q[q["mag"] >= 4.0].groupby(q["t"].dt.strftime("%Y-%m")).size()
    bins = np.round(np.arange(2.0, q["mag"].max() + 0.1, 0.1), 1)
    gr = [{"m": float(m), "n": int((q["mag"] >= m - 1e-9).sum())} for m in bins]

    rep = json.loads((PROCESSED / "quake_report.json").read_text())
    rep["live"] = [_enrich_sequence(dict(x), q) for x in rep.get("live", [])]
    cities = pd.read_csv(PROCESSED / "quake_cities.csv")
    city_rows = [{
        "name": r["name"], "lat": _f(r["lat"], 4), "lon": _f(r["lon"], 4), "population": int(r["population"]),
        "historicalStrong": int(r["historical_strong_events"]), "strongest": r["strongest_event"] if isinstance(r["strongest_event"], str) else None,
        "fault": r.get("nearest_fault") if isinstance(r.get("nearest_fault"), str) else None, "faultKm": _f(r.get("fault_km"), 1),
        "faultSlip": r.get("fault_slip") if isinstance(r.get("fault_slip"), str) else None, "faultMmax": _f(r.get("fault_mmax"), 1),
    } for _, r in cities.iterrows()]

    _write(out / "summary.json", {
        "generatedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "catalog": {"source": "PHIVOLCS", "count": int(len(q)), "first": q["t"].min().isoformat(), "last": now.isoformat()},
        "recent": [ev(r) for _, r in recent.head(40).iterrows()],
        "significant": [ev(r) for _, r in sig.head(60).iterrows()],
        "monthly": {"month": monthly.index.tolist(), "count": monthly.astype(int).tolist()},
        "gutenbergRichter": gr,
        "aftershock": {"params": rep["params"], "backtest": rep["backtest"], "live": rep["live"]},
        "cityHazardTest": {k: {kk: vv for kk, vv in v.items()} for k, v in rep.get("cityBacktest", {}).items()},
        "cities": city_rows,
    })
    shutil.copy(PROCESSED / "faults_ph.geojson", WEB_DATA / "faults.geojson")
    print(f"quake web data: {len(cat):,} hypocentres (M≥{min_mag}), {len(city_rows)} cities")
    # The earthquakes with their own page, and their fixed addresses. If this fails the site keeps the
    # register it has, so it must not stop the rest of the data update: report it and carry on.
    try:
        from .quake_pages import build as quake_pages
        quake_pages()
    except Exception as e:
        print(f"!!! earthquake pages failed: {e!r}")
        print(f"::warning title=earthquake pages::{e!r}")  # GitHub Actions annotation
