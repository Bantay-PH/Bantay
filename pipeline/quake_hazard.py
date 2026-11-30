"""Earthquake layer: long-term exposure by city + aftershock forecasts.

Earthquakes cannot be predicted, so this module only produces the two kinds of
statement seismology supports:

1. Long-term exposure. Smoothed historical seismicity (USGS ComCat, 1900-) gives
   an annual rate of M>=6 earthquakes within 50 km of each city; we report the
   chance of at least one in 50 years and the nearest mapped active fault (GEM).
   This is a transparent proxy, not a full probabilistic seismic hazard analysis.

2. Aftershock forecasts. Reasenberg & Jones (1989):
       rate(t, M) = 10^(a + b (Mm - M)) * (t + c)^-p        [per day]
   fitted to Philippine sequences (M>=6 mainshocks since 2000, USGS M>=4.5
   aftershocks) and backtested leave-one-sequence-out against generic global
   parameters. Live forecasts are issued for any M>=6 in the past 30 days.

Outputs: data/processed/quake_cities.csv, quake_report.json, quake_sequences.csv
"""
from __future__ import annotations

import json
import math
from datetime import datetime, timedelta, timezone

import numpy as np
import pandas as pd
from scipy.optimize import minimize

from .config import PROCESSED

B = 1.0          # Gutenberg-Richter b-value (fixed; standard for R&J)
C = 0.05         # days
MC = 4.5         # USGS completeness used for sequence fitting in the Philippines
GENERIC = {"a": -1.67, "p": 1.08}  # Reasenberg & Jones (1989) generic California values
SEQ_DAYS = 30
FORECAST = (1.0, 8.0)  # forecast window: day 1 to day 8 after the mainshock
TARGET_M = 5.5


def _km(lat1, lon1, lat2, lon2):
    lat1, lon1, lat2, lon2 = map(np.radians, (lat1, lon1, lat2, lon2))
    a = np.sin((lat2 - lat1) / 2) ** 2 + np.cos(lat1) * np.cos(lat2) * np.sin((lon2 - lon1) / 2) ** 2
    return 6371 * 2 * np.arcsin(np.sqrt(a))


def load_usgs() -> pd.DataFrame:
    frames = [pd.read_csv(PROCESSED / "usgs_quakes.csv")]
    hist = PROCESSED / "usgs_quakes_1900_1999.csv"
    if hist.exists():
        frames.append(pd.read_csv(hist))
    df = pd.concat(frames, ignore_index=True).drop_duplicates("id")
    df["t"] = pd.to_datetime(df["time"], utc=True, format="ISO8601")
    return df.sort_values("t").reset_index(drop=True)


# ----------------------------------------------------------------- aftershock model
# rate(t, >=M) = 10^(a_d + alpha (Mm - Mc) - b (M - Mc)) (t + c)^-p   [per day]
# a_d depends on mainshock depth class (shallow <= 70 km, deep > 70 km): deep
# Philippine earthquakes are far less productive. Reduces to Reasenberg & Jones
# when alpha = b and a single a.

DEEP_KM = 70.0
FIT_START = 0.25  # days; skip early hours when the catalog is incomplete


def _integral(t1, t2, p, c=C):
    if abs(p - 1) < 1e-6:
        return np.log((t2 + c) / (t1 + c))
    return ((t2 + c) ** (1 - p) - (t1 + c) ** (1 - p)) / (1 - p)


def productivity(par: dict, mm: float, depth: float) -> float:
    a = par["a_deep"] if depth > DEEP_KM else par["a_shallow"]
    return 10 ** (a + par["alpha"] * (mm - MC))


def expected_count(par: dict, mm: float, depth: float, m: float, t1: float, t2: float) -> float:
    return productivity(par, mm, depth) * 10 ** (-par["b"] * (m - MC)) * _integral(t1, t2, par["p"])


def estimate_b(cat: pd.DataFrame) -> float:
    m = cat.loc[cat["mag"] >= MC, "mag"]
    return float(np.log10(np.e) / (m.mean() - (MC - 0.05)))  # Aki (1965), 0.1 binning


def find_sequences(cat: pd.DataFrame, min_main: float = 6.0) -> list[dict]:
    """Mainshocks M>=min_main since 2000 with no larger event in the prior 30 days
    within 150 km, plus their aftershocks (M>=MC) within a rupture-scaled radius."""
    cat = cat[cat["t"] >= pd.Timestamp("2000-01-01", tz="UTC")]
    seqs = []
    for _, m in cat[cat["mag"] >= min_main].iterrows():
        prior = cat[(cat["t"] < m["t"]) & (cat["t"] >= m["t"] - pd.Timedelta(days=30))]
        if len(prior) and ((prior["mag"] >= m["mag"]) & (_km(m["latitude"], m["longitude"], prior["latitude"], prior["longitude"]) < 150)).any():
            continue
        radius = max(40.0, 2 * 10 ** (-2.44 + 0.59 * m["mag"]))  # ~2x Wells & Coppersmith rupture length
        after = cat[(cat["t"] > m["t"]) & (cat["t"] <= m["t"] + pd.Timedelta(days=SEQ_DAYS))]
        d = _km(m["latitude"], m["longitude"], after["latitude"], after["longitude"])
        aft = after[(d <= radius) & (after["mag"] >= MC)]
        if (aft["mag"] > m["mag"]).any():
            continue
        days = ((aft["t"] - m["t"]).dt.total_seconds() / 86400).to_numpy()
        seqs.append({"id": m["id"], "time": m["t"], "lat": m["latitude"], "lon": m["longitude"], "depth": float(m["depth"]),
                     "mag": float(m["mag"]), "place": m["place"], "radius": radius,
                     "days": days, "mags": aft["mag"].to_numpy()})
    return seqs


def fit(seqs: list[dict], b: float) -> dict:
    """Joint Poisson-process MLE of (a_shallow, a_deep, alpha, p); b and c fixed."""
    def nll(th):
        par = {"a_shallow": th[0], "a_deep": th[1], "alpha": th[2], "p": th[3], "b": b}
        ll = 0.0
        for s in seqs:
            k = productivity(par, s["mag"], s["depth"])
            t = s["days"][s["days"] >= FIT_START]
            ll += np.sum(np.log(k) - par["p"] * np.log(t + C)) - k * _integral(FIT_START, SEQ_DAYS, par["p"])
        return -ll
    r = minimize(nll, x0=[-1.8, -2.5, 0.9, 1.0], bounds=[(-5, 1), (-6, 1), (0.3, 1.5), (0.6, 1.8)], method="L-BFGS-B")
    a_s, a_d, alpha, pp = r.x
    return {"a_shallow": float(a_s), "a_deep": float(a_d), "alpha": float(alpha), "p": float(pp), "b": b}


def _generic(b: float) -> dict:
    # Reasenberg & Jones (1989) generic parameters, no depth distinction
    return {"a_shallow": GENERIC["a"], "a_deep": GENERIC["a"], "alpha": 1.0, "p": GENERIC["p"], "b": 1.0}


def backtest(seqs: list[dict], b: float) -> dict:
    from sklearn.metrics import roc_auc_score
    rows = []
    t1, t2 = FORECAST
    for i, s in enumerate(seqs):
        par = fit(seqs[:i] + seqs[i + 1:], b)
        obs_n = int(np.sum((s["days"] >= t1) & (s["days"] < t2)))
        obs_big = bool(np.any((s["days"] >= t1) & (s["days"] < t2) & (s["mags"] >= TARGET_M)))
        out = {"id": s["id"], "date": s["time"].strftime("%Y-%m-%d"), "mag": s["mag"], "depth": s["depth"],
               "place": s["place"], "observed_n45": obs_n, "observed_m55": obs_big}
        for name, prm in (("ph", par), ("generic", _generic(b))):
            n45 = expected_count(prm, s["mag"], s["depth"], MC, t1, t2)
            n55 = expected_count(prm, s["mag"], s["depth"], TARGET_M, t1, t2)
            out[f"{name}_n45"] = n45
            out[f"{name}_p55"] = 1 - math.exp(-n55)
            out[f"{name}_ll"] = obs_n * math.log(max(n45, 1e-9)) - n45 - math.lgamma(obs_n + 1)
        rows.append(out)
    df = pd.DataFrame(rows)
    y = df["observed_m55"].astype(float)
    clim = float(y.mean())
    res = {"sequences": int(len(df)), "window": f"days {t1:g}–{t2:g} after the mainshock",
           "target": f"at least one M≥{TARGET_M} aftershock", "observed_rate": clim}
    labels = {"ph": "Fitted to Philippine sequences (depth-aware)", "generic": "Generic global parameters (R&J 1989)"}
    res["models"] = {}
    for name in ("ph", "generic"):
        res["models"][labels[name]] = {
            "Brier score": float(np.mean((df[f"{name}_p55"] - y) ** 2)),
            "ROC AUC": float(roc_auc_score(y, df[f"{name}_p55"])) if y.nunique() == 2 else None,
            "Mean forecast": float(df[f"{name}_p55"].mean()),
            "Log-likelihood of M≥4.5 counts": float(df[f"{name}_ll"].sum()),
        }
    res["models"]["Same probability for every sequence (climatology)"] = {
        "Brier score": float(np.mean((clim - y) ** 2)), "ROC AUC": 0.5, "Mean forecast": clim,
        "Log-likelihood of M≥4.5 counts": None,
    }
    df.to_csv(PROCESSED / "quake_sequences.csv", index=False)
    return res


# ----------------------------------------------------------------- long-term

def _fault_index(faults: dict | None) -> list[dict]:
    """Merge same-name segments; estimate max magnitude from total mapped length
    (Wells & Coppersmith 1994, all slip types: M = 5.08 + 1.16 log10 L)."""
    if not faults:
        return []
    by: dict[str, dict] = {}
    for i, f in enumerate(faults["features"]):
        p = f["properties"]
        name = p.get("name") or f"Unnamed fault {i}"
        xy = np.array([c[:2] for c in f["geometry"]["coordinates"]])
        seg = float(np.sum(_km(xy[:-1, 1], xy[:-1, 0], xy[1:, 1], xy[1:, 0]))) if len(xy) > 1 else 0.0
        e = by.setdefault(name, {"name": name, "slip": p.get("slip_type"), "length_km": 0.0, "pts": []})
        e["length_km"] += seg
        e["pts"].append(xy)
    out = []
    for e in by.values():
        e["pts"] = np.vstack(e["pts"])
        e["mmax"] = round(5.08 + 1.16 * math.log10(max(e["length_km"], 5)), 1)
        out.append(e)
    return out


def shaking_radius_km(m):
    """Approximate distance to which an earthquake produces strong shaking
    (roughly MMI VII): ~20 km at M6, ~56 km at M7, ~117 km at M7.7. A simple
    magnitude-distance rule, not a ground-motion model."""
    return 10 ** (0.45 * np.asarray(m) - 1.4)


GRID_DEG = 0.1
KERNEL_KM = 40.0
SRC_SINCE = "1973-01-01"   # USGS/NEIC era: M5+ reasonably complete in the region
SRC_MIN = 5.0
MMAX = 8.5
SRC_DEPTH = 70.0           # crustal + interface sources
SHALLOW_DEPTH = 20.0       # representative source depth for distance calc


def decluster(ev: pd.DataFrame) -> pd.DataFrame:
    """Gardner & Knopoff (1974) windows: drop events that fall inside the
    space-time window of a larger event (aftershocks and foreshocks)."""
    ev = ev.sort_values("mag", ascending=False).reset_index(drop=True)
    t = ev["t"].astype("int64").to_numpy() / 86400e9
    lat, lon, mag = ev["latitude"].to_numpy(), ev["longitude"].to_numpy(), ev["mag"].to_numpy()
    removed = np.zeros(len(ev), bool)
    for i in range(len(ev)):
        if removed[i]:
            continue
        m = mag[i]
        tw = 10 ** (0.032 * m + 2.7389) if m >= 6.5 else 10 ** (0.5409 * m - 0.547)
        dw = 10 ** (0.1238 * m + 0.983)
        cand = (~removed) & (np.abs(t - t[i]) <= tw) & (mag <= m)
        cand[i] = False
        idx = np.where(cand)[0]
        if len(idx):
            near = _km(lat[i], lon[i], lat[idx], lon[idx]) <= dw
            removed[idx[near]] = True
    return ev[~removed]


def seismicity_grid(cat: pd.DataFrame) -> tuple[np.ndarray, np.ndarray, np.ndarray, float, float]:
    """Smoothed annual rate of independent (declustered) M>=SRC_MIN earthquakes
    per grid cell (Frankel 1995)."""
    since = pd.Timestamp(SRC_SINCE, tz="UTC")
    ev = cat[(cat["t"] >= since) & (cat["mag"] >= SRC_MIN) & (cat["depth"] <= SRC_DEPTH)]
    ev = decluster(ev)
    years = (cat["t"].max() - since).days / 365.25
    lats = np.arange(4.0, 21.8, GRID_DEG) + GRID_DEG / 2
    lons = np.arange(115.5, 128.5, GRID_DEG) + GRID_DEG / 2
    LON, LAT = np.meshgrid(lons, lats)
    counts = np.zeros_like(LAT)
    iy = np.clip(((ev["latitude"] - 4.0) / GRID_DEG).astype(int), 0, len(lats) - 1)
    ix = np.clip(((ev["longitude"] - 115.5) / GRID_DEG).astype(int), 0, len(lons) - 1)
    np.add.at(counts, (iy.to_numpy(), ix.to_numpy()), 1)
    # Gaussian smoothing in km (separable approx: cells are ~11 km)
    from scipy.ndimage import gaussian_filter
    sigma_cells = KERNEL_KM / (GRID_DEG * 111.0)
    smooth = gaussian_filter(counts, sigma=sigma_cells, mode="constant")
    smooth *= counts.sum() / max(smooth.sum(), 1e-9)
    m = ev["mag"].to_numpy()
    b = float(np.log10(np.e) / (m.mean() - (SRC_MIN - 0.05)))
    return LAT, LON, smooth / years, b, years


def city_rates(cities: pd.DataFrame, cat: pd.DataFrame) -> tuple[np.ndarray, float, tuple]:
    """Annual rate of strong shaking (~MMI VII+) at each city from smoothed
    seismicity + a truncated Gutenberg-Richter distribution."""
    LAT, LON, rate5, b, _ = seismicity_grid(cat)
    keep = rate5 > 1e-7
    clat, clon, crate = LAT[keep], LON[keep], rate5[keep]
    mags = np.arange(SRC_MIN, MMAX, 0.1)
    cdf = lambda m: (10 ** (-b * (m - SRC_MIN)) - 10 ** (-b * (MMAX - SRC_MIN))) / (1 - 10 ** (-b * (MMAX - SRC_MIN)))  # noqa: E731
    frac = cdf(mags) - cdf(mags + 0.1)
    radii = shaking_radius_km(mags + 0.05)
    lam = np.zeros(len(cities))
    for i, (la, lo) in enumerate(zip(cities["lat"], cities["lon"])):
        hypo = np.sqrt(_km(la, lo, clat, clon) ** 2 + SHALLOW_DEPTH ** 2)
        lam[i] = sum(f * crate[hypo <= r].sum() for f, r in zip(frac, radii))
    return lam, b, (LAT, LON, rate5)


def strong_shaking_observed(cities: pd.DataFrame, ev: pd.DataFrame) -> np.ndarray:
    lat, lon, dep, mag = (ev[c].to_numpy() for c in ("latitude", "longitude", "depth", "mag"))
    rad = shaking_radius_km(mag)
    return np.array([bool((np.sqrt(_km(a, o, lat, lon) ** 2 + dep ** 2) <= rad).any())
                     for a, o in zip(cities["lat"], cities["lon"])])


def backtest_cities(cat: pd.DataFrame) -> dict:
    """Pseudo-prospective test: build the source model from 1973-1999 only, then
    check which cities actually experienced strong shaking in 2000-present."""
    from sklearn.metrics import roc_auc_score
    cities = pd.read_csv(PROCESSED / "ph_cities.csv")
    split = pd.Timestamp("2000-01-01", tz="UTC")
    lam, b, _ = city_rates(cities, cat[cat["t"] < split])
    years = (cat["t"].max() - split).days / 365.25
    pred = 1 - np.exp(-lam * years)
    test = cat[(cat["t"] >= split) & (cat["mag"] >= 5.5) & (cat["depth"] <= 150)]
    obs = strong_shaking_observed(cities, test).astype(float)
    bins = np.quantile(pred, np.linspace(0, 1, 6))
    calib = []
    for lo, hi in zip(bins[:-1], bins[1:]):
        m = (pred >= lo) & (pred <= hi)
        calib.append({"predicted": float(pred[m].mean()), "observed": float(obs[m].mean()), "n": int(m.sum())})
    return {"trainedOn": "1973–1999 earthquakes", "testedOn": f"2000–{cat['t'].max():%Y}", "cities": int(len(cities)),
            "observedShare": float(obs.mean()), "ROC AUC": float(roc_auc_score(obs, pred)),
            "Brier": float(np.mean((pred - obs) ** 2)), "Brier (same chance everywhere)": float(np.mean((obs.mean() - obs) ** 2)),
            "calibration": calib}


def city_exposure(cat: pd.DataFrame, faults: dict | None) -> pd.DataFrame:
    cities = pd.read_csv(PROCESSED / "ph_cities.csv")
    lams, b, (LAT, LON, rate5) = city_rates(cities, cat)
    fidx = _fault_index(faults)
    hist = cat[(cat["mag"] >= 5.5) & (cat["depth"] <= 150)]
    hlat, hlon, hdep, hmag = (hist[c].to_numpy() for c in ("latitude", "longitude", "depth", "mag"))
    rows = []
    for (_, c), lam in zip(cities.iterrows(), lams):
        lam = float(lam)
        hh = np.sqrt(_km(c["lat"], c["lon"], hlat, hlon) ** 2 + hdep ** 2)
        felt = hist[hh <= shaking_radius_km(hmag)].sort_values("mag", ascending=False)
        row = {"name": c["name"], "lat": c["lat"], "lon": c["lon"], "population": int(c["population"]),
               "rate_per_yr": lam, "p50yr": 1 - math.exp(-lam * 50), "return_period_yr": (1 / lam) if lam > 0 else None,
               "historical_strong_events": int(len(felt)),
               "strongest_event": (f"M{felt['mag'].iloc[0]:.1f} · {felt['t'].iloc[0]:%Y}" if len(felt) else None)}
        if fidx:
            best = min(fidx, key=lambda f: _km(c["lat"], c["lon"], f["pts"][:, 1], f["pts"][:, 0]).min())
            row.update({"nearest_fault": best["name"],
                        "fault_km": round(float(_km(c["lat"], c["lon"], best["pts"][:, 1], best["pts"][:, 0]).min()), 1),
                        "fault_slip": best["slip"], "fault_length_km": round(best["length_km"]), "fault_mmax": best["mmax"]})
        rows.append(row)
    out = pd.DataFrame(rows).sort_values("population", ascending=False)
    out.attrs["b"] = b
    out.to_csv(PROCESSED / "quake_cities.csv", index=False)
    # also save the smoothed source grid for the map
    g = pd.DataFrame({"lat": LAT.ravel(), "lon": LON.ravel(), "rate_m5": rate5.ravel()})
    g[g["rate_m5"] > 1e-4].to_csv(PROCESSED / "quake_rate_grid.csv", index=False)
    print(f"source model: b={b:.2f}, Mmax={MMAX}, kernel={KERNEL_KM:g} km")
    return out


# ----------------------------------------------------------------- live

def live_forecasts(cat: pd.DataFrame, par: dict, now: datetime | None = None) -> list[dict]:
    now = now or datetime.now(timezone.utc)
    # Active sequences: M6+ in the past 30 days, or M7+ in the past year (large
    # sequences stay productive for months). Skip events inside a bigger one's sequence.
    ts = pd.Timestamp(now)
    recent = cat[((cat["t"] >= ts - pd.Timedelta(days=30)) & (cat["mag"] >= 6.0))
                 | ((cat["t"] >= ts - pd.Timedelta(days=365)) & (cat["mag"] >= 7.0))]
    keep = []
    for _, m in recent.iterrows():
        bigger = recent[(recent["mag"] > m["mag"]) & (recent["t"] < m["t"])]
        if len(bigger) and (_km(m["latitude"], m["longitude"], bigger["latitude"], bigger["longitude"]) < 150).any():
            continue
        keep.append(m.name)
    recent = recent.loc[keep]
    recent = recent[recent["depth"] <= 300]  # deep-focus events produce negligible aftershock hazard
    out = []
    for _, m in recent.sort_values("t", ascending=False).iterrows():
        age = (pd.Timestamp(now) - m["t"]).total_seconds() / 86400
        t1, t2 = age, age + 7
        dep = float(m["depth"])
        n = lambda mag: expected_count(par, float(m["mag"]), dep, mag, t1, t2)  # noqa: E731
        out.append({"id": m["id"], "time": m["t"].isoformat(), "mag": float(m["mag"]), "place": m["place"],
                    "lat": float(m["latitude"]), "lon": float(m["longitude"]), "depth": dep, "ageDays": round(age, 1),
                    "next7": {"p_m5": 1 - math.exp(-n(5.0)), "p_m6": 1 - math.exp(-n(6.0)),
                              "p_larger": 1 - math.exp(-n(float(m["mag"]))), "expected_m4": n(4.0)}})
    return out


def run() -> dict:
    cat = load_usgs()
    faults_path = PROCESSED / "faults_ph.geojson"
    faults = json.loads(faults_path.read_text()) if faults_path.exists() else None
    b = estimate_b(cat[cat["t"] >= pd.Timestamp("2000-01-01", tz="UTC")])
    seqs = find_sequences(cat)
    par = fit(seqs, b)
    bt = backtest(seqs, b)
    cities = city_exposure(cat, faults)
    live = live_forecasts(cat, par)
    # Long-term city hazard was tested pseudo-prospectively (train <=1999, test 2000-)
    # under three pre-specified source models. None beat a uniform forecast, so the
    # site shows historical facts + fault proximity instead of city probabilities.
    variants = {
        "Declustered M5+ since 1973, depth ≤70 km": {},
        "Declustered M5+ since 1973, depth ≤150 km": {"SRC_DEPTH": 150.0},
        "Declustered M6+ since 1900, depth ≤150 km": {"SRC_DEPTH": 150.0, "SRC_MIN": 6.0, "SRC_SINCE": "1900-01-01"},
    }
    cbt = {}
    g = globals()
    for name, kw in variants.items():
        saved = {k: g[k] for k in kw}
        g.update(kw)
        try:
            cbt[name] = backtest_cities(cat)
        finally:
            g.update(saved)
        print(f"city hazard test [{name}]: AUC={cbt[name]['ROC AUC']:.3f} Brier={cbt[name]['Brier']:.3f} "
              f"(uniform {cbt[name]['Brier (same chance everywhere)']:.3f})")
    report = {"params": {**par, "c": C, "Mc": MC, "deepKm": DEEP_KM},
              "backtest": bt, "cityBacktest": cbt, "live": live,
              "catalog": {"usgs_events": int(len(cat)), "first": cat["t"].min().strftime("%Y-%m-%d"),
                          "last": cat["t"].max().strftime("%Y-%m-%d")}}
    (PROCESSED / "quake_report.json").write_text(json.dumps(report, indent=1, default=str))
    print(f"b={b:.2f}; fit: " + ", ".join(f"{k}={v:.2f}" for k, v in par.items()) + f" from {len(seqs)} sequences")
    print("backtest:", json.dumps(bt, indent=1, default=str))
    print(cities.head(15)[["name", "population", "p50yr", "return_period_yr", "historical_strong_events", "strongest_event", "nearest_fault", "fault_km", "fault_mmax"]].to_string())
    print("live:", live[:3])
    return report
