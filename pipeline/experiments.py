"""Model-selection experiments for the risk index (python -m pipeline experiments).

All scores are out-of-sample under leave-one-(volcano, year)-out CV, so feature
sets, model families and horizons are compared on equal footing. Results go to
data/processed/experiments.json and the Methodology page.
"""
from __future__ import annotations

import json

import numpy as np
import pandas as pd
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.metrics import average_precision_score, brier_score_loss, log_loss, roc_auc_score

from .config import PROCESSED
from .risk_model import (
    FKEYS, H, add_volcano_effects, base_rates, build_features, cross_validate, load_events, onset_table, p_to_score,
)

SIGNALS = ["veq_anom", "veq_trend", "tremor7", "so2_anom", "so2_drop", "plume_anom", "inflation",
           "rockfall_anom", "glow"]
FEATURE_SETS = {
    "Background rate only": ["base_logit"],
    "Alert level only": ["al", "base_logit"],
    "Persistence (recent eruptions)": ["erupt30", "ash30", "ongoing", "base_logit"],
    "Alert level + persistence": ["al", "erupt30", "ash30", "ongoing", "base_logit"],
    "Instrument signals only (no alert level, no eruption history)": SIGNALS + ["base_logit"],
    "Full model without regional earthquakes": [k for k in FKEYS if k != "tecto30"],
    "Full model": FKEYS,
}
C_GRID = [0.003, 0.01, 0.03, 0.1, 0.3]


def _score(df: pd.DataFrame, p: np.ndarray, events: pd.DataFrame) -> dict:
    ok = (df["y_known"] == 1).values & ~np.isnan(p)
    y = df.loc[ok, "y"].values
    q = np.clip(p[ok], 1e-6, 1 - 1e-6)
    d = df.copy()
    d["score_oos"] = [p_to_score(x) if not np.isnan(x) else np.nan for x in p]
    ons = onset_table(d, events)
    flagged = d.loc[ok, "score_oos"] >= 40
    return {
        "ROC AUC": round(float(roc_auc_score(y, q)), 3),
        "Avg precision": round(float(average_precision_score(y, q)), 3),
        "Brier": round(float(brier_score_loss(y, q)), 4),
        "Log loss": round(float(log_loss(y, q)), 4),
        "Onsets flagged": f"{sum(e['detected'] for e in ons)}/{len(ons)}",
        "Quiet days flagged": round(float((d.loc[ok & (d['y'] == 0), 'score_oos'] >= 40).mean()), 3),
        "Precision @ Elevated": round(float(d.loc[ok & flagged.reindex(d.index, fill_value=False), "y"].mean()), 3) if flagged.any() else None,
    }


def _best_logistic(df: pd.DataFrame, keys: list[str]) -> tuple[float, np.ndarray]:
    best = None
    for C in C_GRID:
        p = cross_validate(df, keys, C)
        ok = (df["y_known"] == 1).values & ~np.isnan(p)
        ll = log_loss(df.loc[ok, "y"], np.clip(p[ok], 1e-6, 1 - 1e-6))
        if best is None or ll < best[0]:
            best = (ll, C, p)
    return best[1], best[2]


def _cv_gbm(df: pd.DataFrame, keys: list[str]) -> np.ndarray:
    groups = df["slug"] + ":" + df["year"].astype(str)
    known = (df["y_known"] == 1).values
    oos = np.full(len(df), np.nan)
    for g in groups.unique():
        test = (groups == g).values
        train = ~test & known
        if df.loc[train, "y"].nunique() < 2:
            continue
        m = HistGradientBoostingClassifier(max_depth=3, learning_rate=0.05, max_iter=200, l2_regularization=1.0,
                                           min_samples_leaf=40, random_state=0)
        m.fit(df.loc[train, keys].values, df.loc[train, "y"].values)
        oos[test] = m.predict_proba(df.loc[test, keys].values)[:, 1]
    return oos


def run() -> dict:
    daily = pd.read_csv(PROCESSED / "daily.csv")
    rates = base_rates()
    events = load_events(daily)
    df = build_features(daily, events, rates, horizon=H)
    out: dict = {"featureSets": {}, "modelFamilies": {}, "horizons": {}, "perVolcano": {}}

    for name, keys in FEATURE_SETS.items():
        C, p = _best_logistic(df, keys)
        out["featureSets"][name] = {"C": C, **_score(df, p, events)}
        print(f"{name:62s} C={C:<6} {out['featureSets'][name]}")
        if name == "Full model":
            full_p = p

    fe = add_volcano_effects(df)
    out["modelFamilies"]["Logistic regression"] = out["featureSets"]["Full model"]
    _, pfe = _best_logistic(df, FKEYS + fe)
    out["modelFamilies"]["Logistic + per-volcano baselines"] = _score(df, pfe, events)
    out["modelFamilies"]["Gradient-boosted trees"] = _score(df, _cv_gbm(df, FKEYS), events)
    out["modelFamilies"]["Gradient-boosted trees + per-volcano baselines"] = _score(df, _cv_gbm(df, FKEYS + fe), events)
    out["modelFamilies"]["Blend of both (chosen)"] = _score(df, cross_validate(df, FKEYS + fe, 0.03, "blend"), events)
    for k, v in out["modelFamilies"].items():
        print(f"{k:50s} {v}")

    for h in (7, 14, 30):
        dh = build_features(daily, events, rates, horizon=h)
        fe_h = add_volcano_effects(dh)
        p = cross_validate(dh, FKEYS + fe_h, 0.03, "blend")
        ok = (dh["y_known"] == 1).values & ~np.isnan(p)
        out["horizons"][f"{h} days"] = {
            "positive rate": round(float(dh.loc[ok, "y"].mean()), 3),
            "ROC AUC": round(float(roc_auc_score(dh.loc[ok, "y"], p[ok])), 3),
            "Avg precision": round(float(average_precision_score(dh.loc[ok, "y"], p[ok])), 3),
            "Brier": round(float(brier_score_loss(dh.loc[ok, "y"], p[ok])), 4),
        }
        print(f"horizon {h}: {out['horizons'][f'{h} days']}")

    full_p = cross_validate(df, FKEYS + fe, 0.03, "blend")
    ok = (df["y_known"] == 1).values & ~np.isnan(full_p)
    for slug in sorted(df["slug"].unique()):
        m = ok & (df["slug"] == slug).values
        y = df.loc[m, "y"].values
        if len(set(y)) < 2:
            out["perVolcano"][slug] = {"days": int(m.sum()), "positive rate": round(float(y.mean()), 3) if len(y) else None,
                                       "ROC AUC": None}
            continue
        out["perVolcano"][slug] = {"days": int(m.sum()), "positive rate": round(float(y.mean()), 3),
                                   "ROC AUC": round(float(roc_auc_score(y, full_p[m])), 3)}
    print("per volcano", out["perVolcano"])
    (PROCESSED / "experiments.json").write_text(json.dumps(out, indent=1))
    return out
