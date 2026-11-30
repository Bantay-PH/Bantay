"""Typhoon exposure by place, and an honest test of whether past exposure
predicts future exposure.

A storm "affects" a place when its track passes within RADIUS_KM while at the
given strength (34 kt = tropical storm, 64 kt = typhoon). Track points are 3-hourly
and segments are densified so fast storms aren't missed between fixes.
"""
from __future__ import annotations

import json
import math

import numpy as np
import pandas as pd

from .config import PROCESSED

RADIUS_KM = 100.0
SPLIT = 2003  # train 1980-2002, test 2003-present


def _km(lat1, lon1, lat2, lon2):
    lat1, lon1, lat2, lon2 = map(np.radians, (lat1, lon1, lat2, lon2))
    a = np.sin((lat2 - lat1) / 2) ** 2 + np.cos(lat1) * np.cos(lat2) * np.sin((lon2 - lon1) / 2) ** 2
    return 6371 * 2 * np.arcsin(np.sqrt(a))


def densify(tracks: pd.DataFrame, step_km: float = 25.0) -> pd.DataFrame:
    out = []
    for sid, g in tracks.groupby("sid"):
        g = g.sort_values("time")
        la, lo, w = g["lat"].to_numpy(), g["lon"].to_numpy(), g["wind_kt"].to_numpy()
        for i in range(len(g)):
            out.append((sid, la[i], lo[i], w[i]))
            if i + 1 < len(g):
                d = _km(la[i], lo[i], la[i + 1], lo[i + 1])
                n = int(d // step_km)
                for k in range(1, n + 1):
                    f = k / (n + 1)
                    wi = w[i] if not np.isfinite(w[i + 1]) else (w[i + 1] if not np.isfinite(w[i]) else w[i] + f * (w[i + 1] - w[i]))
                    out.append((sid, la[i] + f * (la[i + 1] - la[i]), lo[i] + f * (lo[i + 1] - lo[i]), wi))
    return pd.DataFrame(out, columns=["sid", "lat", "lon", "wind_kt"])


def exposure(places: pd.DataFrame, pts: pd.DataFrame, storms: pd.DataFrame) -> list[dict]:
    meta = storms.set_index("sid")
    res = []
    for _, c in places.iterrows():
        d = _km(c["lat"], c["lon"], pts["lat"].to_numpy(), pts["lon"].to_numpy())
        near = pts[d <= RADIUS_KM].assign(dist=d[d <= RADIUS_KM])
        per = near.groupby("sid").agg(wind=("wind_kt", "max"), dist=("dist", "min"))
        per = per.join(meta[["season", "name", "local_name", "par_start"]], how="left")
        res.append({"per": per})
    return res


def run() -> dict:
    tracks = pd.read_csv(PROCESSED / "typhoon_tracks.csv", parse_dates=["time"])
    storms = pd.read_csv(PROCESSED / "typhoon_storms.csv")
    cities = pd.read_csv(PROCESSED / "ph_cities.csv")
    pts = densify(tracks)
    first, last = int(storms["season"].min()), int(storms["season"].max())
    years = last - first + 1
    ex = exposure(cities, pts, storms)

    rows = []
    for (_, c), e in zip(cities.iterrows(), ex):
        per = e["per"]
        ty = per[per["wind"] >= 64]
        ts = per[per["wind"] >= 34]
        strongest = per.sort_values("wind", ascending=False).head(1)
        months = pd.to_datetime(ty["par_start"]).dt.month.value_counts().reindex(range(1, 13), fill_value=0)
        rate = len(ty) / years
        rows.append({
            "name": c["name"], "lat": c["lat"], "lon": c["lon"], "population": int(c["population"]),
            "ty_count": int(len(ty)), "ts_count": int(len(ts)), "ty_per_decade": round(rate * 10, 2),
            "p_ty_year": round(1 - math.exp(-rate), 3),
            "strongest": (f"{strongest['name'].iloc[0]}{' (' + strongest['local_name'].iloc[0] + ')' if isinstance(strongest['local_name'].iloc[0], str) else ''} "
                          f"{int(strongest['season'].iloc[0])} · {int(strongest['wind'].iloc[0])} kt") if len(strongest) else None,
            "peak_month": int(months.idxmax()) if months.sum() else None,
            "train_ty": int((ty["season"] < SPLIT).sum()), "test_ty": int((ty["season"] >= SPLIT).sum()),
        })
    df = pd.DataFrame(rows).sort_values("population", ascending=False)
    df.to_csv(PROCESSED / "typhoon_cities.csv", index=False)

    # --- backtest: does 1980-2002 exposure predict 2003-present exposure?
    from scipy.stats import spearmanr
    from sklearn.metrics import roc_auc_score
    tr_years, te_years = SPLIT - first, last - SPLIT + 1
    rate_tr = df["train_ty"] / tr_years
    exp_te = rate_tr * te_years
    obs_te = df["test_ty"]
    rho = float(spearmanr(rate_tr, obs_te).statistic)
    mean_rate = rate_tr.mean()
    # Poisson deviance: place-specific rate vs one national rate
    def dev(mu, y):
        mu = np.maximum(mu, 1e-6)
        return float(2 * np.sum(np.where(y > 0, y * np.log(y / mu), 0) - (y - mu)))
    d_place = dev(exp_te.to_numpy(), obs_te.to_numpy())
    d_flat = dev(np.full(len(df), mean_rate * te_years), obs_te.to_numpy())
    # yearly hit: P(>=1 typhoon within 100 km in a year), per place-year in the test period
    test_hits = []
    for e, r in zip(ex, rate_tr):
        per = e["per"]
        yrs = set(per[(per["wind"] >= 64) & (per["season"] >= SPLIT)]["season"].astype(int))
        p = 1 - math.exp(-r)
        test_hits += [(p, 1.0 if y in yrs else 0.0) for y in range(SPLIT, last + 1)]
    p_arr, y_arr = np.array([t[0] for t in test_hits]), np.array([t[1] for t in test_hits])
    auc = float(roc_auc_score(y_arr, p_arr)) if y_arr.min() != y_arr.max() else None
    bt = {"train": f"{first}–{SPLIT - 1}", "test": f"{SPLIT}–{last}", "places": int(len(df)),
          "spearman": round(rho, 3), "deviance_place": round(d_place, 1), "deviance_uniform": round(d_flat, 1),
          "yearly_auc": round(auc, 3) if auc else None,
          "brier_place": round(float(np.mean((p_arr - y_arr) ** 2)), 4),
          "brier_uniform": round(float(np.mean((y_arr.mean() - y_arr) ** 2)), 4)}

    annual = storms.groupby("season").agg(storms=("sid", "count"), typhoons=("category", lambda c: int(c.isin(["TY", "STY"]).sum())))
    monthly = pd.to_datetime(storms["par_start"]).dt.month.value_counts().reindex(range(1, 13), fill_value=0)
    report = {"radiusKm": RADIUS_KM, "years": f"{first}–{last}", "backtest": bt,
              "annual": {"season": annual.index.astype(int).tolist(), "storms": annual["storms"].tolist(), "typhoons": annual["typhoons"].tolist()},
              "monthly": monthly.astype(int).tolist()}
    (PROCESSED / "typhoon_report.json").write_text(json.dumps(report, indent=1))
    print(f"typhoon exposure: {len(df)} places; backtest {bt}")
    print(df.head(8)[["name", "ty_count", "ty_per_decade", "p_ty_year", "strongest"]].to_string())
    return report
