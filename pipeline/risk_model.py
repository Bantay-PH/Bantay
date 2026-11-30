"""Eruption risk index: feature engineering, model fitting and backtesting.

Target   y(v, t) = 1 if an eruption of volcano v occurs on any day in (t, t+H],
         where t is the observation day covered by a bulletin (bulletin date - 1)
         and H = 30 days. "Eruption" = PHIVOLCS-classified eruptive events
         (explosive/Vulcanian, phreatomagmatic, phreatic, effusive, ash eruptions)
         from the eruption catalog, bulletin "Eruption" rows, and GVP where PHIVOLCS
         has no record. Kanlaon's frequent minor ash-emission events are features,
         not targets.

Model    L2-regularised logistic regression on interpretable anomaly features,
         each measured against the volcano's own trailing baseline.

Backtest leave-one-(volcano, year)-out cross-validation -> out-of-sample daily
         probabilities for every volcano-day; event-level lead times for every onset.

Outputs  data/processed/risk_daily.csv, risk_current.json, model_report.json
"""
from __future__ import annotations

import json
import math
from datetime import date, timedelta

import numpy as np
import pandas as pd
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import average_precision_score, brier_score_loss, log_loss, roc_auc_score, roc_curve
from sklearn.preprocessing import StandardScaler

from .config import PROCESSED
from .volcanoes import BY_BULLETIN_NAME, VOLCANOES

H = 30                  # forecast horizon (days)
KIND = "blend"          # production model family
BASE_WINDOW = 180       # baseline window for anomalies (days)
GAP = 7                 # baseline excludes the most recent week
HIST_START_YEAR = 1626  # start of a reasonably complete historical record
TARGET_EXCLUDE = {"ash emissions"}  # minor, near-continuous: feature only

# p30 -> 0..100 score; bands are 20 points wide.
SCORE_KNOTS = [(0.0, 0.0), (0.02, 20.0), (0.10, 40.0), (0.30, 60.0), (0.60, 80.0), (1.0, 100.0)]
BANDS = ["Low", "Guarded", "Elevated", "High", "Very high"]

FEATURES = [
    # key, label, description
    ("al", "Alert level", "PHIVOLCS alert level on the latest bulletin (0-5)."),
    ("veq_anom", "Earthquake rate vs normal", "log of 7-day mean volcanic-earthquake count relative to the trailing 6-month median."),
    ("veq_trend", "Earthquake trend", "log change of the 3-day mean versus the prior 14 days."),
    ("tremor7", "Volcanic tremor", "log(1 + tremor events in the past 7 days)."),
    ("so2_anom", "SO2 vs normal", "log10 of the latest SO2 flux relative to the trailing 6-month median."),
    ("so2_drop", "SO2 drop", "log10 fall from the 30-day SO2 peak to the latest value (possible sealing of the vent)."),
    ("plume_anom", "Plume height vs normal", "log of the 7-day max plume height relative to the trailing 6-month median."),
    ("inflation", "Short-term inflation", "Share of the past 7 bulletins reporting short-term inflation."),
    ("rockfall_anom", "Rockfalls vs normal", "log of the 7-day mean rockfall count relative to the trailing median."),
    ("glow", "Crater glow", "Crater glow intensity (0 none - 3 intense)."),
    ("ash30", "Recent ash emissions", "log(1 + ash-emission events in the past 30 days)."),
    ("erupt30", "Recent eruptions", "log(1 + eruption days in the past 30 days)."),
    ("ongoing", "Eruption in progress", "1 while a catalogued eruption (e.g. lava effusion) is ongoing."),
    ("tecto30", "Large regional earthquake", "1 if a M>=5.5 earthquake occurred within 150 km in the past 30 days (USGS)."),
    ("base_logit", "Long-term background", "Log-odds of the volcano's historical 30-day eruption probability."),
]
FKEYS = [f[0] for f in FEATURES]


# ----------------------------------------------------------------------------- utils

def p_to_score(p: float) -> float:
    p = min(max(p, 0.0), 1.0)
    for (p0, s0), (p1, s1) in zip(SCORE_KNOTS, SCORE_KNOTS[1:]):
        if p <= p1:
            return s0 + (s1 - s0) * (p - p0) / (p1 - p0)
    return 100.0


def score_band(score: float) -> tuple[str, int]:
    i = min(4, int(score // 20))
    return BANDS[i], i


def logit(p: float) -> float:
    p = min(max(p, 1e-6), 1 - 1e-6)
    return math.log(p / (1 - p))


def _d(s) -> date:
    return date.fromisoformat(str(s)[:10])


# ----------------------------------------------------------------------------- events

def load_events(daily: pd.DataFrame) -> pd.DataFrame:
    """One row per (volcano slug, eruptive day). Columns: slug, day, kind, source, target."""
    rows = []
    cat = pd.read_csv(PROCESSED / "eruptions_phivolcs.csv")
    today = date.today()
    for _, r in cat.dropna(subset=["start"]).iterrows():
        kind = str(r.get("event_class") or r.get("eruption_type") or "").strip()
        target = kind.lower() not in TARGET_EXCLUDE
        s = _d(r["start"])
        e = today if bool(r.get("ongoing")) else (_d(r["end"]) if isinstance(r.get("end"), str) else s)
        if r.get("precision") == "year":  # year-only dates can't be placed on a day
            e = s
        # only expand multi-day spans for effusive/lava eruptions; others are point events
        multi = any(k in kind.lower() for k in ("effusive", "lava", "strombolian"))
        days = (e - s).days if multi else 0
        for k in range(0, max(days, 0) + 1):
            rows.append({"slug": r["slug"], "day": s + timedelta(days=k), "kind": kind, "source": "PHIVOLCS catalog",
                         "target": target, "onset_day": s})
    # Bulletin-reported eruptions (obs day = bulletin date - 1)
    if "eruption_events" in daily:
        for _, r in daily[daily["eruption_events"].fillna(0) > 0].iterrows():
            v = BY_BULLETIN_NAME.get(r["volcano"])
            if v is None:
                continue
            d = _d(r["date"]) - timedelta(days=1)
            rows.append({"slug": v.slug, "day": d, "kind": "Eruption (bulletin)", "source": "PHIVOLCS bulletin",
                         "target": True, "onset_day": d})
    ev = pd.DataFrame(rows)
    # GVP onsets in the bulletin era that PHIVOLCS doesn't list (VEI >= 1)
    gpath = PROCESSED / "gvp_eruptions.csv"
    if gpath.exists():
        g = pd.read_csv(gpath)
        num_to_slug = {v.gvp: v.slug for v in VOLCANOES if v.gvp}
        g = g[(g["StartDateYear"] >= 2021) & (g["ExplosivityIndexMax"].fillna(1) >= 1)]
        for _, r in g.iterrows():
            slug = num_to_slug.get(int(r["Volcano_Number"]))
            if not slug or not r.get("StartDateMonth") or not r.get("StartDateDay"):
                continue
            try:
                d = date(int(r["StartDateYear"]), int(r["StartDateMonth"]), int(r["StartDateDay"]))
            except ValueError:
                continue
            near = ev[(ev["slug"] == slug) & (ev["day"].apply(lambda x: abs((x - d).days) <= 60))] if len(ev) else ev
            if near.empty:
                rows.append({"slug": slug, "day": d, "kind": "Eruption (GVP)", "source": "Smithsonian GVP",
                             "target": True, "onset_day": d})
        ev = pd.DataFrame(rows)
    ev = ev.sort_values(["slug", "day", "target"], ascending=[True, True, False]).drop_duplicates(["slug", "day", "target"])
    return ev


def base_rates() -> dict[str, float]:
    """Historical annual eruption rate per volcano -> 30-day probability."""
    cat = pd.read_csv(PROCESSED / "eruptions_phivolcs.csv")
    counts = {}
    c = cat[cat["approx_year"] >= HIST_START_YEAR].groupby("slug")["eruption_no"].nunique()
    counts.update(c.to_dict())
    gpath = PROCESSED / "gvp_eruptions.csv"
    if gpath.exists():
        g = pd.read_csv(gpath)
        g = g[(g["StartDateYear"] >= HIST_START_YEAR) & (g["Activity_Type"].str.contains("Confirmed", na=False))]
        num_to_slug = {v.gvp: v.slug for v in VOLCANOES if v.gvp}
        for num, n in g.groupby("Volcano_Number").size().items():
            slug = num_to_slug.get(int(num))
            if slug:
                counts[slug] = max(counts.get(slug, 0), int(n))
    years = date.today().year - HIST_START_YEAR
    out = {}
    for v in VOLCANOES:
        lam = (counts.get(v.slug, 0) + 0.5) / years
        out[v.slug] = 1 - math.exp(-lam * H / 365.25)
    return out


# ----------------------------------------------------------------------------- features

def _log1p(s):
    return np.log1p(np.clip(s, 0, None))


def build_features(daily: pd.DataFrame, events: pd.DataFrame, rates: dict[str, float], horizon: int = H) -> pd.DataFrame:
    usgs = pd.read_csv(PROCESSED / "usgs_quakes.csv") if (PROCESSED / "usgs_quakes.csv").exists() else None
    frames = []
    for name, g in daily.groupby("volcano"):
        v = BY_BULLETIN_NAME.get(name)
        if v is None:
            continue
        g = g.copy()
        g["obs"] = pd.to_datetime(g["date"]) - pd.Timedelta(days=1)
        g = g.drop_duplicates("obs").set_index("obs").sort_index()
        idx = pd.date_range(g.index.min(), g.index.max(), freq="D")
        f = g.reindex(idx)
        f.index.name = "obs"
        out = pd.DataFrame(index=idx)
        out["volcano"] = name
        out["slug"] = v.slug
        out["bulletin_date"] = (idx + pd.Timedelta(days=1)).strftime("%Y-%m-%d")
        out["has_bulletin"] = f["alert_level"].notna().astype(int)

        out["al"] = f["alert_level"].ffill(limit=10)

        veq = f.get("veq")
        veq = veq if veq is not None else pd.Series(np.nan, index=idx)
        m7 = veq.rolling(7, min_periods=2).mean()
        base = veq.shift(GAP).rolling(BASE_WINDOW, min_periods=30).median()
        out["veq7"] = m7
        out["veq_anom"] = (_log1p(m7) - _log1p(base)).clip(-3, 5)
        out["veq_trend"] = (_log1p(veq.rolling(3, min_periods=1).mean()) - _log1p(veq.shift(3).rolling(14, min_periods=3).mean())).clip(-3, 4)

        tremor = f.get("tremor_events", pd.Series(np.nan, index=idx)).fillna(0)
        if "seismicity_text" in f:  # bulletins that mention tremor without a parsable count
            tremor = tremor.where(tremor > 0, f["seismicity_text"].fillna("").str.contains("tremor", case=False).astype(float))
        out["tremor7"] = _log1p(tremor.rolling(7, min_periods=1).sum())

        # SO2: as-of latest measurement (each bulletin repeats the last measurement + its date)
        so2 = g[["so2_tpd", "so2_date"]].dropna() if "so2_tpd" in g else pd.DataFrame(columns=["so2_tpd", "so2_date"])
        so2 = so2.assign(md=pd.to_datetime(so2["so2_date"], errors="coerce")).dropna(subset=["md"])
        so2 = so2.drop_duplicates("md").set_index("md")["so2_tpd"].sort_index()
        so2 = so2[so2 > 0]
        if len(so2):
            meas = so2.reindex(idx.union(so2.index)).sort_index()
            latest = meas.ffill(limit=14).reindex(idx)
            med = so2.rolling(f"{BASE_WINDOW}D", min_periods=3).median().reindex(idx.union(so2.index)).ffill().reindex(idx).shift(GAP)
            peak = so2.rolling("30D").max().reindex(idx.union(so2.index)).ffill(limit=30).reindex(idx)
            out["so2"] = latest
            out["so2_anom"] = (np.log10(latest) - np.log10(med)).clip(-2, 2)
            out["so2_drop"] = (np.log10(peak) - np.log10(latest)).clip(0, 2)
        else:
            out["so2"] = np.nan
            out["so2_anom"] = np.nan
            out["so2_drop"] = np.nan

        plume = f.get("plume_height_m", pd.Series(np.nan, index=idx))
        pmax = plume.fillna(0).rolling(7, min_periods=1).max()
        pbase = plume.fillna(0).shift(GAP).rolling(BASE_WINDOW, min_periods=30).median()
        out["plume"] = plume
        out["plume_anom"] = (_log1p(pmax) - _log1p(pbase)).clip(-3, 4)

        infl = f.get("deform_short_term_inflation", pd.Series(np.nan, index=idx))
        out["inflation"] = infl.rolling(7, min_periods=1).mean()

        rock = f.get("rockfall", pd.Series(np.nan, index=idx))
        rbase = rock.fillna(0).shift(GAP).rolling(BASE_WINDOW, min_periods=30).median()
        out["rockfall"] = rock
        out["rockfall_anom"] = (_log1p(rock.fillna(0).rolling(7, min_periods=1).mean()) - _log1p(rbase)).clip(-3, 5)
        out["glow"] = f.get("crater_glow", pd.Series(np.nan, index=idx)).ffill(limit=3)

        ash = f.get("ash_emission_events", pd.Series(np.nan, index=idx)).fillna(0)
        out["ash30"] = _log1p(ash.rolling(30, min_periods=1).sum())

        # eruption history known at t (event days <= t)
        ev = events[(events["slug"] == v.slug) & events["target"]]
        ev_days = pd.Series(1.0, index=pd.to_datetime(sorted(set(ev["day"])))) if len(ev) else pd.Series(dtype=float)
        ev_daily = ev_days.reindex(pd.date_range(min(idx.min(), ev_days.index.min() if len(ev_days) else idx.min()),
                                                 idx.max() + pd.Timedelta(days=horizon + 1), freq="D")).fillna(0)
        out["erupt30"] = _log1p(ev_daily.rolling(30, min_periods=1).sum().reindex(idx))
        ongoing_days = set()
        for _, r in events[(events["slug"] == v.slug) & events["kind"].str.contains("ffusive|lava|strombolian", case=False, na=False)].iterrows():
            ongoing_days.add(pd.Timestamp(r["day"]))
        out["ongoing"] = [1.0 if (t in ongoing_days and (t - pd.Timedelta(days=1)) in ongoing_days) else 0.0 for t in idx]

        # target: any eruption day in (t, t+horizon]
        fut = ev_daily[::-1].rolling(horizon, min_periods=1).sum()[::-1].shift(-1)
        out["y"] = (fut.reindex(idx) > 0).astype(int)
        out["erupt_today"] = ev_daily.reindex(idx).fillna(0)
        # rows whose label window extends past the last available day are unknown
        out.loc[out.index > (pd.Timestamp(date.today()) - pd.Timedelta(days=horizon)), "y_known"] = 0
        out["y_known"] = out["y_known"].fillna(1)

        # regional tectonics
        if usgs is not None:
            u = usgs[usgs["mag"] >= 5.5].copy()
            dlat = np.radians(u["latitude"] - v.lat)
            dlon = np.radians(u["longitude"] - v.lon)
            a = np.sin(dlat / 2) ** 2 + np.cos(np.radians(v.lat)) * np.cos(np.radians(u["latitude"])) * np.sin(dlon / 2) ** 2
            u["km"] = 6371 * 2 * np.arcsin(np.sqrt(a))
            near = pd.to_datetime(u.loc[u["km"] <= 150, "time"].str[:10]).value_counts()
            s = near.reindex(pd.date_range(idx.min() - pd.Timedelta(days=31), idx.max(), freq="D")).fillna(0)
            out["tecto30"] = (s.rolling(30, min_periods=1).sum().reindex(idx) > 0).astype(float)
        else:
            out["tecto30"] = 0.0

        out["base_p30"] = rates.get(v.slug, 0.001)
        out["base_logit"] = logit(rates.get(v.slug, 0.001))
        out["year"] = idx.year
        frames.append(out[out["has_bulletin"] > 0].reset_index())
    feats = pd.concat(frames, ignore_index=True)
    fill0 = [k for k in FKEYS if k not in ("al", "base_logit")]
    feats[fill0] = feats[fill0].fillna(0.0)
    feats["al"] = feats["al"].fillna(1.0)
    return feats


# ----------------------------------------------------------------------------- modelling

def _fit(X: np.ndarray, y: np.ndarray, C: float):
    sc = StandardScaler().fit(X)
    m = LogisticRegression(C=C, max_iter=2000).fit(sc.transform(X), y)
    return sc, m


def _predict(sc, m, X):
    return m.predict_proba(sc.transform(X))[:, 1]


def _gbm():
    from sklearn.ensemble import HistGradientBoostingClassifier
    return HistGradientBoostingClassifier(max_depth=3, learning_rate=0.05, max_iter=250, l2_regularization=1.0,
                                          min_samples_leaf=60, random_state=0)


class Model:
    """kind: 'logistic' | 'gbm' | 'blend' (mean of the two probabilities)."""

    def __init__(self, kind: str, C: float = 0.01):
        self.kind, self.C = kind, C

    def fit(self, X, y):
        if self.kind in ("logistic", "blend"):
            self.lr = _fit(X, y, self.C)
        if self.kind in ("gbm", "blend"):
            self.gb = _gbm().fit(X, y)
        return self

    def predict(self, X):
        ps = []
        if self.kind in ("logistic", "blend"):
            ps.append(_predict(*self.lr, X))
        if self.kind in ("gbm", "blend"):
            ps.append(self.gb.predict_proba(X)[:, 1])
        return np.mean(ps, axis=0)


def cross_validate(df: pd.DataFrame, keys: list[str], C: float, kind: str = "logistic") -> np.ndarray:
    """Leave-one-(volcano, year)-out out-of-sample probabilities."""
    groups = df["slug"] + ":" + df["year"].astype(str)
    oos = np.full(len(df), np.nan)
    known = df["y_known"] == 1
    for g in groups.unique():
        test = (groups == g).values
        train = (~test) & known.values
        if df.loc[train, "y"].nunique() < 2:
            continue
        m = Model(kind, C).fit(df.loc[train, keys].values, df.loc[train, "y"].values)
        oos[test] = m.predict(df.loc[test, keys].values)
    return oos


def add_volcano_effects(df: pd.DataFrame) -> list[str]:
    """One-hot volcano indicators: each volcano's own propensity in the bulletin era,
    learned from its other years under leave-one-(volcano, year)-out CV."""
    cols = []
    for slug in sorted(df["slug"].unique()):
        c = f"vol_{slug}"
        df[c] = (df["slug"] == slug).astype(float)
        cols.append(c)
    return cols


def _metrics(y, p) -> dict:
    return {
        "ROC AUC": float(roc_auc_score(y, p)),
        "Average precision": float(average_precision_score(y, p)),
        "Brier score": float(brier_score_loss(y, p)),
        "Log loss": float(log_loss(y, np.clip(p, 1e-6, 1 - 1e-6))),
    }


def onset_table(df: pd.DataFrame, events: pd.DataFrame, score_col: str = "score_oos") -> list[dict]:
    """New eruption onsets (no eruption in the previous 30 days) within the bulletin era."""
    out = []
    ev = events[events["target"]].copy()
    for slug, g in ev.groupby("slug"):
        days = sorted(set(g["day"]))
        sub = df[df["slug"] == slug].set_index("obs")
        if sub.empty:
            continue
        lo, hi = sub.index.min().date(), sub.index.max().date()
        prev = None
        for d in days:
            if prev is not None and (d - prev).days <= 30:
                prev = d
                continue
            prev = d
            if not (lo + timedelta(days=30) <= d <= hi):
                continue
            window = sub.loc[pd.Timestamp(d - timedelta(days=30)): pd.Timestamp(d - timedelta(days=1))]
            if window.empty:
                continue
            s = window[score_col]
            lead = 0
            for val in s[::-1]:
                if val >= 40:
                    lead += 1
                else:
                    break
            last14 = s.loc[pd.Timestamp(d - timedelta(days=14)):]
            kind = g[g["day"] == d]["kind"].iloc[0]
            out.append({
                "volcano": BY_SLUG_NAME.get(slug, slug), "slug": slug, "date": d.isoformat(), "kind": kind,
                "leadDays": int(lead) if lead > 0 else None,
                "maxScoreBefore": float(s.max()),
                "alertBefore": int(window["al"].iloc[-1]) if pd.notna(window["al"].iloc[-1]) else None,
                "detected": bool((last14 >= 40).any()),
            })
    return sorted(out, key=lambda r: r["date"])


BY_SLUG_NAME = {v.slug: v.name for v in VOLCANOES}


def track_record(df: pd.DataFrame, onsets: list[dict]) -> dict[str, dict]:
    """Per-volcano out-of-sample record, shown on each volcano page so readers can
    tell where the index's day-to-day changes have been a useful warning."""
    out = {}
    for slug, g in df.groupby("slug"):
        yv, pv = g["y"].to_numpy(), g["p_oos"].to_numpy()
        ons = [e for e in onsets if e["slug"] == slug]
        hi = g["score_oos"] >= 60
        out[slug] = {
            "days": int(len(g)),
            "eruptionDays": int(yv.sum()),
            "positiveRate": round(float(yv.mean()), 3),
            "onsets": len(ons),
            "onsetsFlagged": int(sum(e["detected"] for e in ons)),
            "auc": round(float(roc_auc_score(yv, pv)), 3) if 0 < yv.sum() < len(yv) else None,
            "highDays": int(hi.sum()),
            "highFollowed": round(float(g.loc[hi, "y"].mean()), 3) if hi.any() else None,
            "from": str(g["obs"].min().date()), "to": str(g["obs"].max().date()),
        }
    return out


def run() -> None:
    daily = pd.read_csv(PROCESSED / "daily.csv")
    rates = base_rates()
    events = load_events(daily)
    events.to_csv(PROCESSED / "eruption_events.csv", index=False)
    df = build_features(daily, events, rates)
    known = df["y_known"] == 1
    print(f"feature rows: {len(df)} ({known.sum()} labelled), positives {df.loc[known, 'y'].mean():.1%}, "
          f"volcanoes {sorted(df['slug'].unique())}")

    # --- production model: blend of (logistic + volcano effects) and gradient-boosted
    # trees, chosen by out-of-sample comparison (see `python -m pipeline experiments`).
    fe = add_volcano_effects(df)
    KEYS = FKEYS + fe
    grid = [0.003, 0.01, 0.03]
    tuning = {}
    for C in grid:
        p = cross_validate(df, KEYS, C, KIND)
        ok = known & ~np.isnan(p)
        tuning[C] = log_loss(df.loc[ok, "y"], np.clip(p[ok], 1e-6, 1 - 1e-6))
    C = min(tuning, key=tuning.get)
    print("C grid (OOS log loss):", {k: round(v, 4) for k, v in tuning.items()}, "-> C =", C)

    df["p_oos"] = cross_validate(df, KEYS, C, KIND)
    df["score_oos"] = df["p_oos"].apply(lambda p: p_to_score(p) if pd.notna(p) else np.nan)
    ok = known & df["p_oos"].notna()
    y = df.loc[ok, "y"].values

    metrics = _metrics(y, df.loc[ok, "p_oos"].values)
    baselines = {"Full model": metrics}
    for name, keys in {
        "Long-term background only": ["base_logit"],
        "PHIVOLCS alert level only": ["al", "base_logit"],
        "Recent eruptions only (persistence)": ["erupt30", "ongoing", "ash30", "base_logit"],
    }.items():
        p = cross_validate(df, keys, C)
        m = ok & ~np.isnan(p)
        baselines[name] = _metrics(df.loc[m, "y"].values, p[m])

    onsets = onset_table(df, events)
    det = [e for e in onsets]
    hit = sum(e["detected"] for e in det)
    leads = [e["leadDays"] for e in det if e["leadDays"]]
    flagged = df.loc[ok, "score_oos"] >= 40
    precision_at_40 = float(df.loc[ok & flagged, "y"].mean()) if flagged.any() else float("nan")
    quiet_flag_rate = float((df.loc[ok & (df["y"] == 0), "score_oos"] >= 40).mean())
    high = df.loc[ok, "score_oos"] >= 60
    precision_at_60 = float(df.loc[ok & high, "y"].mean()) if high.any() else float("nan")
    quiet_flag_rate_60 = float((df.loc[ok & (df["y"] == 0), "score_oos"] >= 60).mean())

    # --- final model on all labelled data
    final = Model(KIND, C).fit(df.loc[known, KEYS].values, df.loc[known, "y"].values)
    df["p_full"] = final.predict(df[KEYS].values)
    sc, model = final.lr  # logistic component, reported for transparency
    coef_all = model.coef_[0] / sc.scale_
    coef_raw = coef_all[: len(FKEYS)]  # per raw unit
    intercept_raw = model.intercept_[0] - np.sum(model.coef_[0] * sc.mean_ / sc.scale_)

    # --- current risk per volcano with driver contributions
    current = {}
    today = pd.Timestamp(date.today())
    for slug, g in df.groupby("slug"):
        last = g.sort_values("obs").iloc[-1]
        fresh = (today - last["obs"]).days <= 30
        # Counterfactual attribution: change in log-odds if this one signal were at
        # its normal level (0 = no anomaly / no recent activity / alert level 0).
        x = last[KEYS].astype(float).to_numpy()[None, :]
        lo = logit(float(final.predict(x)[0]))
        contribs = []
        for i, (k, label, _) in enumerate(FEATURES):
            if k == "base_logit" or float(last[k]) == 0.0:
                continue
            xr = x.copy()
            xr[0, i] = 0.0
            c = lo - logit(float(final.predict(xr)[0]))
            if abs(c) < 0.02:
                continue
            contribs.append({"key": k, "label": label, "contribution": round(float(c), 3), "value": float(last[k])})
        current[slug] = {
            "fresh": bool(fresh),
            "asOf": last["bulletin_date"],
            "p30": float(last["p_full"]),
            "drivers": contribs,
            "features": {k: (None if pd.isna(last[k]) else float(last[k]))
                         for k in FKEYS + ["veq7", "so2", "plume", "rockfall"]},
        }

    # --- calibration + ROC for the report
    pv = df.loc[ok, "p_oos"].values
    bins = np.quantile(pv, np.linspace(0, 1, 11))
    calib = []
    for a, b in zip(bins[:-1], bins[1:]):
        m = (pv >= a) & (pv <= b)
        if m.sum():
            calib.append({"bin": f"{a:.3f}-{b:.3f}", "predicted": float(pv[m].mean()), "observed": float(y[m].mean()), "n": int(m.sum())})
    fpr, tpr, _ = roc_curve(y, pv)
    step = max(1, len(fpr) // 60)
    roc = [{"fpr": float(a), "tpr": float(b)} for a, b in zip(fpr[::step], tpr[::step])] + [{"fpr": 1.0, "tpr": 1.0}]

    first, last_d = df["obs"].min().date(), df["obs"].max().date()
    report = {
        "horizonDays": H,
        "trainedOn": f"{int(known.sum()):,} volcano-days of bulletins ({first:%b %Y} – {last_d:%b %Y}), "
                     f"{df['slug'].nunique()} volcanoes",
        "C": C,
        "intercept": float(intercept_raw),
        "model": "Average of a regularised logistic regression (with per-volcano baselines) and gradient-boosted trees",
        "features": [{"key": k, "label": lab, "coef": float(b), "description": desc}
                     for (k, lab, desc), b in zip(FEATURES, coef_raw)],
        "metrics": {
            "ROC AUC": round(metrics["ROC AUC"], 3),
            "Average precision": round(metrics["Average precision"], 3),
            "Brier score": round(metrics["Brier score"], 4),
            "Eruption onsets tested": len(det),
            "Onsets flagged ≥ Elevated within 14 days": f"{hit} of {len(det)}",
            "Median lead time (flagged onsets)": f"{int(np.median(leads))} days" if leads else "n/a",
            "Eruption followed an Elevated score": f"{precision_at_40:.0%}",
            "Quiet days scored ≥ Elevated": f"{quiet_flag_rate:.0%}",
            "Eruption followed a High score": f"{precision_at_60:.0%}",
            "Quiet days scored ≥ High": f"{quiet_flag_rate_60:.0%}",
            "Onsets preceded by a High score (30 days)": f"{sum(e['maxScoreBefore'] >= 60 for e in onsets)} of {len(onsets)}",
        },
        "baselines": {k: {kk: round(vv, 3) for kk, vv in v.items()} for k, v in baselines.items()},
        "events": [{k: v for k, v in e.items() if k != "slug"} for e in onsets],
        "trackRecord": track_record(df[ok], onsets),
        "calibration": calib,
        "roc": roc,
        "notes": [
            "Only the modern bulletin archive (mid-2021 onward) can currently be downloaded; the 2000–2020 archive returns server errors at PHIVOLCS. The model therefore learns from about five years and a few dozen eruption onsets, and will improve as the record grows.",
            "Small phreatic (steam-driven) eruptions at Taal and Bulusan can occur with little or no precursory change in the monitored signals. No statistical model can reliably anticipate them.",
            "The alert level is itself an expert synthesis of the same data, so part of the model's skill is inherited from PHIVOLCS's own assessment.",
            "The model is an average of two: a logistic regression with per-volcano baselines and gradient-boosted decision trees. It was chosen over simpler alternatives by out-of-sample comparison (Model selection, below).",
            "Regularisation strength and model family were chosen by cross-validated log loss on the same folds used for the reported metrics, which may make the figures slightly optimistic.",
            "Driver bars show how much the odds would change if that one signal returned to normal, holding the rest fixed. Because the trees capture interactions, the bars need not add up exactly.",
            "Volcanoes without daily bulletins are scored only from their long-term eruption frequency; their index cannot respond to new unrest.",
            "This is an independent research tool, not an official forecast. Always follow PHIVOLCS advisories.",
        ],
    }
    (PROCESSED / "model_report.json").write_text(json.dumps(report, indent=1, default=str))
    (PROCESSED / "risk_current.json").write_text(json.dumps({"rates": rates, "current": current}, indent=1, default=str))
    keep = ["slug", "volcano", "obs", "bulletin_date", "y", "y_known", "p_oos", "score_oos", "p_full"] + FKEYS
    df[keep].to_csv(PROCESSED / "risk_daily.csv", index=False)

    print("OOS metrics:", {k: round(v, 3) for k, v in metrics.items()})
    for k, v in baselines.items():
        print(f"  {k:38s}", {kk: round(vv, 3) for kk, vv in v.items()})
    print(f"onsets: {hit}/{len(det)} flagged; median lead {np.median(leads) if leads else None}; "
          f"precision@40 {precision_at_40:.2f}; quiet-day flag rate {quiet_flag_rate:.3f}")
    for e in onsets:
        print(f"   {e['volcano']:9s} {e['date']} {e['kind'][:28]:28s} max={e['maxScoreBefore']:5.1f} "
              f"AL={e['alertBefore']} lead={e['leadDays']} {'HIT' if e['detected'] else 'miss'}")
    print("coefficients (per raw unit):")
    for (k, lab, _), b in zip(FEATURES, coef_raw):
        print(f"   {k:14s} {b:+.3f}")
    for slug, c in current.items():
        print(f"   now {slug:9s} p30={c['p30']:.3f} score={p_to_score(c['p30']):.0f} fresh={c['fresh']} asOf={c['asOf']}")
