"""Tropical cyclones affecting the Philippines.

Historical tracks: IBTrACS v04r01 (NOAA NCEI), Western Pacific basin, 1980 onward
(the satellite era, consistently observed). Live storms: GDACS.

Winds are 1-minute sustained (JTWC/"USA") in knots where available, otherwise the
WMO (JMA, 10-minute) value scaled by 1.14 to approximate 1-minute winds.
Categories (JTWC): TD < 34 kt, TS 34-63, TY 64-129, STY >= 130.
"""
from __future__ import annotations

import io
import json
from datetime import date, datetime, timedelta, timezone

import numpy as np
import pandas as pd

from .config import PROCESSED, RAW
from .http import PoliteSession

IBTRACS = "https://www.ncei.noaa.gov/data/international-best-track-archive-for-climate-stewardship-ibtracs/v04r01/access/csv"
GDACS = "https://www.gdacs.org/gdacsapi/api"
BOX = dict(lat0=0.0, lat1=30.0, lon0=105.0, lon1=145.0)   # tracks kept for display
PAR = dict(lat0=5.0, lat1=25.0, lon0=115.0, lon1=135.0)   # PAGASA area of responsibility (approx.)
SINCE = 1980

# International name (season) -> PAGASA local name, for well-documented storms.
LOCAL_NAMES = {
    ("HAIYAN", 2013): "Yolanda", ("RAI", 2021): "Odette", ("GONI", 2020): "Rolly", ("VAMCO", 2020): "Ulysses",
    ("MANGKHUT", 2018): "Ompong", ("BOPHA", 2012): "Pablo", ("KETSANA", 2009): "Ondoy", ("PARMA", 2009): "Pepeng",
    ("DURIAN", 2006): "Reming", ("WASHI", 2011): "Sendong", ("HAIMA", 2016): "Lawin", ("NOCK-TEN", 2016): "Nina",
    ("MEGI", 2010): "Juan", ("NORU", 2022): "Karding", ("NALGAE", 2022): "Paeng", ("DOKSURI", 2023): "Egay",
    ("RAMMASUN", 2014): "Glenda", ("HAGUPIT", 2014): "Ruby", ("KOPPU", 2015): "Lando", ("KAMMURI", 2019): "Tisoy",
    ("PHANFONE", 2019): "Ursula", ("MOLAVE", 2020): "Quinta", ("UTOR", 2013): "Labuyo", ("XANGSANE", 2006): "Milenyo",
    ("FENGSHEN", 2008): "Frank", ("TRAMI", 2024): "Kristine", ("KONG-REY", 2024): "Leon", ("YINXING", 2024): "Marce",
    ("TORAJI", 2024): "Nika", ("USAGI", 2024): "Ofel", ("MAN-YI", 2024): "Pepito", ("GAEMI", 2024): "Carina",
}

NOTABLE = [("HAIYAN", 2013), ("BOPHA", 2012), ("RAI", 2021), ("GONI", 2020), ("MANGKHUT", 2018), ("KETSANA", 2009),
           ("WASHI", 2011), ("DURIAN", 2006), ("HAGUPIT", 2014), ("VAMCO", 2020), ("NALGAE", 2022), ("TRAMI", 2024),
           ("MAN-YI", 2024), ("HAIMA", 2016), ("MEGI", 2010)]


def category(kt: float) -> str:
    if not np.isfinite(kt):
        return "NA"  # no wind estimate
    return "STY" if kt >= 130 else "TY" if kt >= 64 else "TS" if kt >= 34 else "TD"


def _read(text: str) -> pd.DataFrame:
    cols = ["SID", "SEASON", "NAME", "ISO_TIME", "NATURE", "LAT", "LON", "WMO_WIND", "WMO_PRES", "USA_WIND",
            "USA_PRES", "DIST2LAND", "TRACK_TYPE", "USA_RMW"]
    df = pd.read_csv(io.StringIO(text), skiprows=[1], usecols=lambda c: c in cols, keep_default_na=False,
                     na_values=[" ", ""], low_memory=False)
    for c in ("SEASON", "LAT", "LON", "WMO_WIND", "WMO_PRES", "USA_WIND", "USA_PRES", "DIST2LAND", "USA_RMW"):
        df[c] = pd.to_numeric(df[c], errors="coerce")
    return df


def download(full: bool = False) -> pd.DataFrame:
    """Full West Pacific archive once (cached); afterwards refresh from last3years."""
    http = PoliteSession(rate_per_sec=1, timeout=600)
    import lzma
    raw = RAW / "ibtracs.WP.list.v04r01.csv"
    xz = RAW / "ibtracs.WP.list.v04r01.csv.xz"  # committed copy (fits GitHub's file limit)
    if full or not (raw.exists() or xz.exists()):
        r = http.get(f"{IBTRACS}/ibtracs.WP.list.v04r01.csv")
        r.raise_for_status()
        xz.write_bytes(lzma.compress(r.content, preset=6))
    text = raw.read_text(encoding="utf-8", errors="replace") if raw.exists() else lzma.decompress(xz.read_bytes()).decode("utf-8", "replace")
    df = _read(text)
    # merge the frequently-updated recent file over the archive
    try:
        r = http.get(f"{IBTRACS}/ibtracs.last3years.list.v04r01.csv")
        if r.ok:
            recent = _read(r.text)
            df = pd.concat([df[~df["SID"].isin(recent["SID"])], recent], ignore_index=True)
    except Exception as e:  # keep the archive if the refresh fails
        print("IBTrACS recent refresh failed:", e)

    # keep best tracks and recent PROVISIONAL tracks; drop alternative "spur" tracks
    df = df[(df["SEASON"] >= SINCE) & ~df["TRACK_TYPE"].fillna("main").str.startswith("spur")]
    df = df[df["LAT"].between(BOX["lat0"], BOX["lat1"]) & df["LON"].between(BOX["lon0"], BOX["lon1"])].copy()
    df["wind_kt"] = df["USA_WIND"].where(df["USA_WIND"].notna(), df["WMO_WIND"] * 1.14)
    df["pres_hpa"] = df["USA_PRES"].where(df["USA_PRES"].notna(), df["WMO_PRES"])
    df["time"] = pd.to_datetime(df["ISO_TIME"], errors="coerce")
    df = df.dropna(subset=["time", "LAT", "LON"])
    in_par = df["LAT"].between(PAR["lat0"], PAR["lat1"]) & df["LON"].between(PAR["lon0"], PAR["lon1"])
    keep = df.loc[in_par, "SID"].unique()
    df = df[df["SID"].isin(keep)].sort_values(["SID", "time"])
    tracks = df.rename(columns={"SID": "sid", "SEASON": "season", "NAME": "name", "LAT": "lat", "LON": "lon",
                                "NATURE": "nature", "DIST2LAND": "dist2land_km", "USA_RMW": "rmw_nmi"})
    tracks = tracks[["sid", "season", "name", "time", "lat", "lon", "wind_kt", "pres_hpa", "nature", "dist2land_km", "rmw_nmi"]]
    tracks.to_csv(PROCESSED / "typhoon_tracks.csv", index=False)

    rows = []
    for sid, g in tracks.groupby("sid"):
        name = str(g["name"].iloc[0]).strip()
        season = int(g["season"].iloc[0])
        gp = g[g["lat"].between(PAR["lat0"], PAR["lat1"]) & g["lon"].between(PAR["lon0"], PAR["lon1"])]
        vmax = float(g["wind_kt"].max()) if g["wind_kt"].notna().any() else np.nan
        rows.append({
            "sid": sid, "name": name.title() if name not in ("NOT_NAMED", "UNNAMED") else "Unnamed",
            "local_name": LOCAL_NAMES.get((name, season)), "season": season,
            "start": g["time"].min().isoformat(), "end": g["time"].max().isoformat(),
            "par_start": gp["time"].min().isoformat(), "par_end": gp["time"].max().isoformat(),
            "max_wind_kt": vmax, "par_max_wind_kt": float(gp["wind_kt"].max()) if gp["wind_kt"].notna().any() else np.nan,
            "min_pres_hpa": float(g["pres_hpa"].min()) if g["pres_hpa"].notna().any() else np.nan,
            "category": category(vmax), "notable": (name, season) in NOTABLE,
        })
    storms = pd.DataFrame(rows).sort_values("start")
    storms.to_csv(PROCESSED / "typhoon_storms.csv", index=False)
    print(f"IBTrACS: {len(storms)} storms entered the PAR since {SINCE} ({(storms['category'].isin(['TY','STY'])).sum()} typhoons); "
          f"{len(tracks):,} track points; latest {tracks['time'].max()}")
    return tracks


def active() -> list[dict]:
    """Active tropical cyclones near the Philippines from GDACS (with forecast track if available)."""
    http = PoliteSession(rate_per_sec=1, timeout=60)
    http.session.headers.update({"Accept": "application/json"})
    today = date.today()
    out = []
    try:
        r = http.get(f"{GDACS}/events/geteventlist/SEARCH", params={
            "eventlist": "TC", "fromDate": (today - timedelta(days=10)).isoformat(), "toDate": today.isoformat()})
        r.raise_for_status()
        feats = [] if r.status_code == 204 or not r.text.strip() else r.json().get("features", [])  # 204 = no storms
    except Exception as e:
        print("GDACS unavailable:", e)
        feats = []
    now = datetime.now(timezone.utc)
    for f in feats:
        p = f.get("properties", {})
        lon, lat = (f.get("geometry") or {}).get("coordinates", [None, None])[:2]
        if lat is None or not (BOX["lat0"] <= lat <= BOX["lat1"] and BOX["lon0"] <= lon <= BOX["lon1"]):
            continue
        to = p.get("todate")
        try:
            ended = datetime.fromisoformat(str(to).replace("Z", "+00:00")).replace(tzinfo=timezone.utc) < now - timedelta(hours=36)
        except ValueError:
            ended = False
        if ended or str(p.get("iscurrent", "true")).lower() == "false":
            continue
        ev = {"id": p.get("eventid"), "episode": p.get("episodeid"), "name": p.get("eventname") or p.get("name"),
              "lat": lat, "lon": lon, "alert": p.get("alertlevel"), "from": p.get("fromdate"), "to": to,
              "severity": (p.get("severitydata") or {}).get("severitytext"), "url": (p.get("url") or {}).get("report"),
              "track": []}
        try:
            g = http.get(f"{GDACS}/polygons/getgeometry", params={"eventtype": "TC", "eventid": ev["id"], "episodeid": ev["episode"]})
            for gf in g.json().get("features", []):
                gp = gf.get("properties", {})
                geom = gf.get("geometry", {})
                if geom.get("type") == "Point" and gp.get("Class", "").startswith("Point"):
                    ev["track"].append({"lon": geom["coordinates"][0], "lat": geom["coordinates"][1],
                                        "time": gp.get("polygondate") or gp.get("trackdate"),
                                        "forecast": "forecast" in str(gp).lower(), "wind_kmh": gp.get("windspeed")})
        except Exception:
            pass
        out.append(ev)
    (PROCESSED / "typhoons_active.json").write_text(json.dumps(out, indent=1, default=str))
    print(f"GDACS: {len(out)} active storm(s) in the region")
    return out
