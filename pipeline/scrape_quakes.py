"""Snapshot located volcanic earthquakes from WOVOdat's /eqplotted page.

The endpoint only serves a rolling ~2-week window, so running this at least
weekly (the scheduled `update` runs it every time) accumulates a permanent
catalog in data/processed/volcanic_quakes.csv, de-duplicated by event id.
"""
from __future__ import annotations

import json
import time

import pandas as pd

from .config import BASE_URL, PROCESSED, RAW_QUAKES, ensure_dirs
from .http import PoliteSession
from .volcanoes import VOLCANOES

LOCATORS = ("seisan", "hypodd", "enveloc")
COLS = {
    "sd_evn_id": "event_id", "exactime": "time", "sd_evn_elat": "lat", "sd_evn_elon": "lon",
    "sd_evn_edep": "depth_km", "sd_evn_dur": "duration_s", "sd_evn_rms": "rms",
    "sd_evn_pmag": "mag_p", "sd_evn_smag": "mag_s", "sd_evn_eqtype": "eq_type", "p_amp": "amplitude",
    "vd_name": "vd_code",
}


def snapshot() -> pd.DataFrame:
    ensure_dirs()
    http = PoliteSession(rate_per_sec=1)
    # The JSON endpoint requires the session cookie set by the page itself.
    http.get(f"{BASE_URL}/eqplotted/located")
    stamp = time.strftime("%Y-%m-%d")
    outdir = RAW_QUAKES / stamp
    outdir.mkdir(parents=True, exist_ok=True)
    rows = []
    for v in VOLCANOES:
        if not v.wovodat_id:
            continue
        for loc in LOCATORS:
            resp = http.get(f"{BASE_URL}/eqplotted/plotted-default", params={"vol": v.wovodat_id, "typeEQ": loc},
                            headers={"X-Requested-With": "XMLHttpRequest", "Referer": f"{BASE_URL}/eqplotted/located"})
            if resp.status_code != 200 or not resp.text.strip():
                continue
            (outdir / f"{v.slug}_{loc}.json").write_text(resp.text, encoding="utf-8")
            try:
                data = json.loads(resp.text)
            except json.JSONDecodeError:
                continue
            if not isinstance(data, dict):
                continue
            block = data.get(loc) or {}
            for group in (block.values() if isinstance(block, dict) else [block]):
                for ev in group or []:
                    r = {COLS[k]: ev.get(k) for k in COLS}
                    r.update({"volcano": v.slug, "locator": loc})
                    rows.append(r)
    new = pd.DataFrame(rows)
    path = PROCESSED / "volcanic_quakes.csv"
    if path.exists():
        new = pd.concat([pd.read_csv(path, dtype={"event_id": str}), new], ignore_index=True)
    if new.empty:
        print("quakes: no events returned")
        return new
    new["event_id"] = new["event_id"].astype(str)
    for c in ("lat", "lon", "depth_km", "duration_s", "rms", "mag_p", "mag_s", "amplitude"):
        new[c] = pd.to_numeric(new[c], errors="coerce")
    new = new.drop_duplicates(["locator", "event_id"], keep="last").sort_values("time")
    new.to_csv(path, index=False)
    print(f"quakes: {len(rows)} events in window; catalog now {len(new)} events "
          f"({new['time'].min()} .. {new['time'].max()})")
    return new
