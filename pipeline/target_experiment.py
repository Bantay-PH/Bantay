"""Experiment: what should the eruption risk index forecast?

Compares three target definitions under the production setup (same features,
blend model, C, leave-one-(volcano, year)-out cross-validation):

  A  any eruption day within 30 days                 (current production target)
  B  significant eruptions: as A, but minor steam-driven phreatic blasts do not count
  C  new eruptive episodes: an eruption after >= 30 quiet days, forecast only on days
     with no eruption in the previous 30 days (active days would show "erupting")

Every variant is judged on the same yardsticks: days scored High (>= 60) with no
eruption of any kind in the next 30 days, long false-alarm runs, and how many new
eruption episodes were flagged in advance. Writes data/processed/target_experiment.json.

    python -m pipeline.target_experiment
"""
from __future__ import annotations

import json
from datetime import timedelta

import numpy as np
import pandas as pd

from .config import PROCESSED
from .risk_model import (FKEYS, H, KIND, add_volcano_effects, base_rates, build_features, cross_validate, load_events,
                         p_to_score, _metrics)

C = 0.01
MINOR = {"phreatic"}  # kinds that variant B no longer treats as eruptions


def _day_sets(events: pd.DataFrame, keep) -> dict[str, set]:
    ev = events[events["target"] & events["kind"].fillna("").str.lower().map(keep)]
    return {s: set(pd.to_datetime(sorted(set(g["day"])))) for s, g in ev.groupby("slug")}


def _within(days: set, t: pd.Timestamp, a: int, b: int) -> bool:
    """any day in (t + a, t + b]"""
    return any(t + timedelta(days=a) < d <= t + timedelta(days=b) for d in days)


def label(df: pd.DataFrame, days: dict[str, set]) -> np.ndarray:
    return np.array([int(_within(days.get(s, set()), t, 0, H)) for s, t in zip(df["slug"], df["obs"])])


def episode_onsets(all_days: dict[str, set]) -> dict[str, list]:
    out = {}
    for s, days in all_days.items():
        prev, ons = None, []
        for d in sorted(days):
            if prev is None or (d - prev).days > 30:
                ons.append(d)
            prev = d
        out[s] = ons
    return out


def run() -> dict:
    daily = pd.read_csv(PROCESSED / "daily.csv")
    events = load_events(daily)
    base = build_features(daily, events, base_rates())
    base["obs"] = pd.to_datetime(base["obs"])
    keys = FKEYS + add_volcano_effects(base)

    any_days = _day_sets(events, lambda k: True)
    sig_days = _day_sets(events, lambda k: k not in MINOR)
    onsets = episode_onsets(any_days)
    onset_set = {s: set(v) for s, v in onsets.items()}

    # common "did it erupt?" truth for judging false alarms: any eruption in the next 30 days
    erupted_ahead = label(base, any_days)
    active = np.array([int(_within(any_days.get(s, set()), t, -30, 0)) for s, t in zip(base["slug"], base["obs"])])

    variants = {}
    for name, y, use in [
        ("A  any eruption day (current)", erupted_ahead, np.ones(len(base), bool)),
        ("B  significant eruptions (no minor phreatic)", label(base, sig_days), np.ones(len(base), bool)),
        ("C  new eruptive episodes (quiet days only)", label(base, onset_set), active == 0),
    ]:
        df = base.copy()
        df["y"] = y
        df.loc[~use, "y_known"] = 0
        df["p"] = cross_validate(df, keys, C, KIND)
        df.loc[~use, "p"] = np.nan
        df["score"] = df["p"].apply(lambda p: p_to_score(p) if pd.notna(p) else np.nan)
        variants[name] = df

    report = {}
    for name, df in variants.items():
        known = (df["y_known"] == 1) & df["p"].notna()
        own = _metrics(df.loc[known, "y"].values, df.loc[known, "p"].values)
        row = {"own-target": {k: round(v, 3) for k, v in own.items()}, "positive rate": round(df.loc[known, "y"].mean(), 3)}
        for slug in ["taal", "kanlaon", "mayon", "bulusan"]:
            m = known & (df["slug"] == slug)
            g = df[m].sort_values("obs")
            hi = g["score"] >= 60
            fa = hi & (erupted_ahead[g.index] == 0)
            # longest run of consecutive High days with no eruption following
            run_, best = 0, 0
            for v in fa.values:
                run_ = run_ + 1 if v else 0
                best = max(best, run_)
            auc = None
            if g["y"].nunique() == 2:
                from sklearn.metrics import roc_auc_score
                auc = round(float(roc_auc_score(g["y"], g["p"])), 3)
            row[slug] = {"days scored": int(len(g)), "High+ days": int(hi.sum()), "share High+": round(hi.mean(), 3) if len(g) else None,
                         "High+ with no eruption in 30d": int(fa.sum()), "false-alarm share of High+": round(fa.sum() / max(hi.sum(), 1), 3),
                         "longest false-alarm run (days)": int(best), "High+ days in 2023": int((hi & (g["obs"].dt.year == 2023)).sum()),
                         "own-target AUC": auc}
        # new-episode detection, on a common list of onsets
        det_el, det_hi, n = 0, 0, 0
        for slug, ons in onsets.items():
            sub = df[df["slug"] == slug].set_index("obs")
            if sub.empty:
                continue
            lo, hi_ = sub.index.min(), sub.index.max()
            for d in ons:
                if not (lo + timedelta(days=30) <= d <= hi_):
                    continue
                w = sub.loc[d - timedelta(days=30): d - timedelta(days=1), "score"]
                if w.notna().sum() == 0:
                    continue
                n += 1
                det_el += bool((w.loc[d - timedelta(days=14):] >= 40).any())
                det_hi += bool((w >= 60).any())
        row["new episodes"] = {"tested": n, "Elevated within 14 days before": det_el, "High within 30 days before": det_hi}
        latest = df[df["slug"] == "taal"].sort_values("obs").iloc[-1]
        row["taal latest"] = {"day": str(latest["obs"].date()), "score": None if pd.isna(latest["score"]) else round(float(latest["score"]), 1),
                              "active (erupted in last 30 days)": bool(active[latest.name])}
        report[name] = row
    (PROCESSED / "target_experiment.json").write_text(json.dumps(report, indent=1, default=str))
    return report


if __name__ == "__main__":
    rep = run()
    for name, row in rep.items():
        print(f"\n=== {name}")
        print("  own target:", row["own-target"], "| positive rate", row["positive rate"])
        for slug in ["taal", "kanlaon", "mayon", "bulusan"]:
            print(f"  {slug:8s}", row[slug])
        print("  new episodes:", row["new episodes"])
        print("  taal latest:", row["taal latest"])
