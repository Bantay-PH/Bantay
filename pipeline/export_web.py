"""Export compact JSON for the website (web/public/data/)."""
from __future__ import annotations

import json
import math
from datetime import date, datetime, timedelta

import numpy as np
import pandas as pd

from .textclean import clean_strings
from .config import PROCESSED, WEB_DATA
from .risk_model import p_to_score, score_band
from .scrape_index import load_index
from .volcanoes import BY_BULLETIN_NAME, VOLCANOES

GLOW = ["None", "Faint", "Fair", "Intense"]


def _clean(v):
    if v is None:
        return None
    if isinstance(v, (float, np.floating)):
        if math.isnan(v) or math.isinf(v):
            return None
        return round(float(v), 3)
    if isinstance(v, (np.integer,)):
        return int(v)
    if isinstance(v, str) and v.strip() == "":
        return None
    return v


def _num(v, nd=1):
    v = _clean(v)
    return None if v is None else round(float(v), nd)


def _sanitize(o):
    if isinstance(o, dict):
        return {k: _sanitize(v) for k, v in o.items()}
    if isinstance(o, (list, tuple)):
        return [_sanitize(v) for v in o]
    if isinstance(o, (float, np.floating)):
        return None if (math.isnan(o) or math.isinf(o)) else float(o)
    if isinstance(o, np.integer):
        return int(o)
    if isinstance(o, np.bool_):
        return bool(o)
    return o


def _write(path, obj) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(clean_strings(_sanitize(obj)), ensure_ascii=False, separators=(",", ":"), default=str, allow_nan=False))


def driver_display(key: str, f: dict) -> str:
    g = lambda k: f.get(k) if f.get(k) is not None else 0.0  # noqa: E731
    if key == "al":
        return f"Level {int(g('al'))}"
    if key == "veq_anom":
        return f"{g('veq7'):.0f}/day · ×{math.exp(g('veq_anom')):.1f} normal"
    if key == "veq_trend":
        r = math.exp(g("veq_trend"))
        return f"{'rising' if r >= 1 else 'falling'} ×{r if r >= 1 else 1 / r:.1f}"
    if key == "tremor7":
        return f"{math.expm1(g('tremor7')):.0f} events in 7 days"
    if key == "so2_anom":
        return f"{g('so2'):,.0f} t/day · ×{10 ** g('so2_anom'):.1f} normal"
    if key == "so2_drop":
        return f"÷{10 ** g('so2_drop'):.1f} from 30-day peak"
    if key == "plume_anom":
        return f"{g('plume'):,.0f} m · ×{math.exp(g('plume_anom')):.1f} normal"
    if key == "inflation":
        return f"{round(g('inflation') * 7)} of last 7 bulletins"
    if key == "rockfall_anom":
        return f"×{math.exp(g('rockfall_anom')):.1f} normal"
    if key == "glow":
        return GLOW[min(3, int(round(g("glow"))))]
    if key == "ash30":
        return f"{math.expm1(g('ash30')):.0f} events in 30 days"
    if key == "erupt30":
        return f"{math.expm1(g('erupt30')):.0f} eruption days in 30 days"
    if key == "ongoing":
        return "Yes"
    if key == "tecto30":
        return "M≥5.5 within 150 km"
    return ""


def export() -> None:
    WEB_DATA.mkdir(parents=True, exist_ok=True)
    daily = pd.read_csv(PROCESSED / "daily.csv")
    iss = pd.read_csv(PROCESSED / "issuances.csv")
    risk_daily = pd.read_csv(PROCESSED / "risk_daily.csv")
    rc = json.loads((PROCESSED / "risk_current.json").read_text())
    rates, current = rc["rates"], rc["current"]
    report = json.loads((PROCESSED / "model_report.json").read_text())
    events = pd.read_csv(PROCESSED / "eruption_events.csv")
    cat = pd.read_csv(PROCESSED / "eruptions_phivolcs.csv")
    gvp_v = pd.read_csv(PROCESSED / "gvp_volcanoes.csv") if (PROCESSED / "gvp_volcanoes.csv").exists() else pd.DataFrame()
    gvp_e = pd.read_csv(PROCESSED / "gvp_eruptions.csv") if (PROCESSED / "gvp_eruptions.csv").exists() else pd.DataFrame()
    quakes = pd.read_csv(PROCESSED / "volcanic_quakes.csv") if (PROCESSED / "volcanic_quakes.csv").exists() else pd.DataFrame()
    index = pd.DataFrame(load_index())
    feats_by_slug = {s: c["features"] for s, c in current.items()}
    today = date.today()

    summaries = []
    for v in VOLCANOES:
        gv = gvp_v[gvp_v["Volcano_Number"] == v.gvp].iloc[0] if v.gvp and len(gvp_v) and (gvp_v["Volcano_Number"] == v.gvp).any() else None
        d = daily[daily["volcano"] == v.bulletin_name].sort_values("date") if v.bulletin_name else daily.iloc[0:0]
        last = d.iloc[-1] if len(d) else None
        fresh = last is not None and (today - date.fromisoformat(last["date"])).days <= 30
        cur = current.get(v.slug)

        # --- risk
        base = rates.get(v.slug, 0.001)
        if cur and cur["fresh"]:
            p30, basis, as_of = cur["p30"], "monitoring", cur["asOf"]
            drivers = [{"key": x["key"], "label": x["label"], "contribution": x["contribution"],
                        "display": driver_display(x["key"], feats_by_slug[v.slug])} for x in cur["drivers"]]
        else:
            p30, basis, as_of, drivers = base, "base-rate", None, []
        score = p_to_score(p30)
        band, bi = score_band(score)

        # --- eruption history
        ce = cat[cat["slug"] == v.slug]
        ev = events[(events["slug"] == v.slug) & (events["target"])]
        last_er = None
        starts = [s for s in ce["start"].dropna()] + [str(x) for x in ev["day"]]
        if starts:
            ls = max(starts)
            row = ce[ce["start"] == ls]
            kind = (row["event_class"].iloc[0] if len(row) else ev[ev["day"].astype(str) == ls]["kind"].iloc[0]) if (len(row) or len(ev)) else None
            ongoing = ce[ce["ongoing"]]
            if len(ongoing):  # an ongoing eruption outranks later point events in the summary
                ls, kind = ongoing["start"].max(), ongoing.sort_values("start")["event_class"].iloc[-1]
            last_er = {"date": ls, "year": int(ls[:4]), "kind": kind, "ongoing": bool(len(ongoing))}
        elif v.gvp and len(gvp_e):
            ge = gvp_e[gvp_e["Volcano_Number"] == v.gvp]
            if len(ge):
                last_er = {"date": None, "year": int(ge["StartDateYear"].max()), "kind": None, "ongoing": False}
        n_er = max(ce["eruption_no"].nunique(), len(gvp_e[gvp_e["Volcano_Number"] == v.gvp]) if v.gvp and len(gvp_e) else 0)

        rd = risk_daily[risk_daily["slug"] == v.slug].sort_values("obs")
        spark = [round(p_to_score(p), 1) for p in rd["p_oos"].fillna(rd["p_full"]).tail(90)] if fresh else []
        if spark:
            spark[-1] = round(score, 1)

        summaries.append({
            "slug": v.slug, "name": v.name,
            "lat": float(gv["Latitude"]) if gv is not None else v.lat,
            "lon": float(gv["Longitude"]) if gv is not None else v.lon,
            "elevation": int(gv["Elevation"]) if gv is not None and pd.notna(gv["Elevation"]) else v.elevation_m,
            "province": v.province, "region": v.region,
            "type": (gv["Primary_Volcano_Type"] if gv is not None else "Stratovolcano"),
            "monitored": bool(fresh), "pdzKm": v.pdz_km,
            "alert": ({"level": int(last["alert_level"]), "status": last["status_text"], "date": last["date"]}
                      if fresh and pd.notna(last["alert_level"]) else None),
            "latest": ({
                "date": last["date"], "veq": _clean(last.get("veq")), "so2": _clean(last.get("so2_tpd")),
                "so2Date": _clean(last.get("so2_date")), "plumeHeight": _clean(last.get("plume_height_m")),
                "plumeText": _clean(last.get("plume_text")), "deformation": _clean(last.get("deformation_text")),
                "seismicityText": _clean(last.get("seismicity_text")), "glow": _clean(last.get("glow_text")),
                "lakeTemp": _clean(last.get("lake_temp_c")), "lakePh": _clean(last.get("lake_ph")),
            } if fresh else None),
            "risk": {"score": round(score, 1), "band": band, "bandIndex": bi, "p30": round(p30, 4),
                     "basis": basis, "asOf": as_of, "drivers": drivers, "baseRateP30": round(base, 5),
                     "track": report.get("trackRecord", {}).get(v.slug)},
            "lastEruption": last_er,
            "eruptionCount": int(n_er),
            "spark": spark,
        })

        # --- detail
        series = None
        if len(d):
            dd = d.drop_duplicates("date").set_index("date")
            rr = rd.set_index("bulletin_date")
            risk_col = rr["p_oos"].fillna(rr["p_full"]).map(p_to_score)
            dates = list(dd.index)
            so2 = [None] * len(dates)
            pos = {dt: i for i, dt in enumerate(dates)}
            seen = set()
            for i, (dt, row) in enumerate(dd.iterrows()):
                md, val = row.get("so2_date"), row.get("so2_tpd")
                if pd.isna(val) or not isinstance(md, str) or md in seen:
                    continue
                seen.add(md)
                j = pos.get(md, pos.get((date.fromisoformat(md) + timedelta(days=1)).isoformat(), i))
                so2[j] = _num(val, 0)
            risk_vals = [(_num(risk_col.get(dt), 1) if dt in risk_col.index else None) for dt in dates]
            if fresh and risk_vals:
                risk_vals[-1] = round(score, 1)
            series = {
                "date": dates,
                "veq": [_clean(x) for x in dd.get("veq", pd.Series(index=dd.index, dtype=float))],
                "so2": so2,
                "plume": [_clean(x) for x in dd.get("plume_height_m", pd.Series(index=dd.index, dtype=float))],
                "alert": [_clean(x) for x in dd["alert_level"]],
                "risk": risk_vals,
                "tremor": [_clean(x) for x in dd.get("tremor_events", pd.Series(index=dd.index, dtype=float))],
                "rockfall": [_clean(x) for x in dd.get("rockfall", pd.Series(index=dd.index, dtype=float))],
            }

        eruptions = []
        gve = gvp_e[gvp_e["Volcano_Number"] == v.gvp] if v.gvp and len(gvp_e) else pd.DataFrame()
        vei_by_year = {int(r["StartDateYear"]): _clean(r["ExplosivityIndexMax"]) for _, r in gve.iterrows()} if len(gve) else {}
        for no, grp in ce.groupby("eruption_no", sort=False):
            g0 = grp.sort_values("start").iloc[0]
            yr = _clean(g0["approx_year"])
            eruptions.append({
                "start": _clean(g0["start"]), "end": _clean(grp["end"].dropna().max()) if grp["end"].notna().any() else None,
                "year": int(yr) if yr is not None else None, "ongoing": bool(grp["ongoing"].any()),
                "kind": _clean(g0["eruption_type"]) or "Eruption",
                "description": _clean(g0["description"]) or _clean(g0.get("activity_type")) or "",
                "vei": vei_by_year.get(int(yr)) if yr is not None else None, "source": "PHIVOLCS",
            })
        have_years = {e["year"] for e in eruptions if e["year"]}
        for _, r in gve.iterrows():
            y = int(r["StartDateYear"])
            if y in have_years or y < 1000:
                continue
            start = None
            if pd.notna(r["StartDateMonth"]) and r["StartDateMonth"] and pd.notna(r["StartDateDay"]) and r["StartDateDay"]:
                try:
                    start = date(y, int(r["StartDateMonth"]), int(r["StartDateDay"])).isoformat()
                except ValueError:
                    start = None
            eruptions.append({"start": start, "end": None, "year": y, "ongoing": False, "kind": "Eruption",
                              "description": "", "vei": _clean(r["ExplosivityIndexMax"]), "source": "GVP"})

        marks = [{"start": str(r["day"]), "end": None, "year": int(str(r["day"])[:4]), "ongoing": False,
                  "kind": r["kind"], "description": "", "vei": None, "source": "PHIVOLCS"}
                 for _, r in ev.drop_duplicates("onset_day").iterrows()]

        qq = []
        if len(quakes):
            q = quakes[(quakes["volcano"] == v.slug)].copy()
            q = q.sort_values("locator").drop_duplicates("event_id")
            for _, r in q.iterrows():
                if pd.isna(r["lat"]) or pd.isna(r["lon"]) or pd.isna(r["depth_km"]):
                    continue
                mag = r["mag_s"] if pd.notna(r.get("mag_s")) else r.get("mag_p")
                qq.append({"t": r["time"], "lat": float(r["lat"]), "lon": float(r["lon"]),
                           "depth": float(r["depth_km"]), "mag": _num(mag, 1), "type": _clean(r.get("eq_type")) or ""})

        vb = iss[iss["volcano"] == v.bulletin_name] if v.bulletin_name else iss.iloc[0:0]
        bulletins = []
        if len(vb):
            vb = vb.assign(lr=(vb["lang"] != "en").astype(int)).sort_values(["date", "type", "lr"], ascending=[False, True, True])
            pair = index[index["volcano"] == v.bulletin_name].set_index(["date", "type", "bid"]) if len(index) else None
            for (_, _, bid), grp in vb.groupby(["date", "type", "bid"], sort=False):
                r = grp.iloc[0]
                params = json.loads(r["parameters_json"]) if isinstance(r.get("parameters_json"), str) else []
                en = fil = None
                if pair is not None and (r["date"], r["type"], str(int(bid))) in pair.index:
                    pr = pair.loc[(r["date"], r["type"], str(int(bid)))]
                    pr = pr.iloc[0] if isinstance(pr, pd.DataFrame) else pr
                    en, fil = (pr["en_url"] or None), (pr["fil_url"] or None)
                title = " · ".join(x for x in [_clean(r.get("subtitle")), _clean(r.get("period"))] if x) if params else \
                    (_clean(r.get("body_text")) or "").split("\n")[0][:160]
                bulletins.append({
                    "date": r["date"], "type": r["type"], "title": title, "en": en, "fil": fil,
                    "alert": _clean(r.get("alert_level")), "status": _clean(r.get("status_text")),
                    "params": [{k: p[k] for k in ("label", "sublabel", "value") if p.get(k)} for p in params] or None,
                    "body": (_clean(r.get("body_text")) or "")[:4000] or None,
                })
            bulletins.sort(key=lambda b: b["date"], reverse=True)
        _write(WEB_DATA / "bulletins" / f"{v.slug}.json", bulletins)
        latest_b = next((b for b in bulletins if b["type"] == "bulletin"), bulletins[0] if bulletins else None)

        _write(WEB_DATA / "volcano" / f"{v.slug}.json", {
            "slug": v.slug,
            "summary": _clean(gv["Geological_Summary"]) if gv is not None else None,
            "landform": _clean(gv["Volcanic_Landform"]) if gv is not None else None,
            "rockType": _clean(gv["Major_Rock_Type"]) if gv is not None else None,
            "tectonic": _clean(gv["Tectonic_Setting"]) if gv is not None else None,
            "photo": None,
            "series": series,
            "eruptions": eruptions,
            "events": marks,
            "quakes": qq,
            "latestBulletin": latest_b,
            "bulletinCount": len(bulletins),
        })

    _write(WEB_DATA / "volcanoes.json", summaries)
    model_out = {k: v for k, v in report.items() if k not in ("C", "intercept")}
    if (PROCESSED / "experiments.json").exists():
        model_out["experiments"] = json.loads((PROCESSED / "experiments.json").read_text())
    _write(WEB_DATA / "model.json", model_out)
    ok = iss.drop_duplicates(["volcano", "date", "type", "bid"])
    _write(WEB_DATA / "manifest.json", {
        "generatedAt": datetime.now().isoformat(timespec="seconds"),
        "latestBulletinDate": ok["date"].max(),
        "firstBulletinDate": ok["date"].min(),
        "bulletinCount": int(len(ok)),
        "sources": [
            {"name": "DOST-PHIVOLCS WOVOdat bulletins", "url": "https://wovodat.phivolcs.dost.gov.ph/bulletin/list-of-bulletin",
             "note": "Daily 24-hour volcano bulletins, advisories and alert-level notices (2021–present)."},
            {"name": "PHIVOLCS eruption history", "url": "https://wovodat.phivolcs.dost.gov.ph/volcan/erupt-history",
             "note": "Catalog of historical eruptions of Philippine volcanoes (under review by PHIVOLCS)."},
            {"name": "PHIVOLCS located volcanic earthquakes", "url": "https://wovodat.phivolcs.dost.gov.ph/eqplotted/located",
             "note": "Hypocentres of recent volcanic earthquakes, archived daily by this project."},
            {"name": "Smithsonian Global Volcanism Program", "url": "https://volcano.si.edu",
             "note": "Volcanoes of the World database: volcano metadata, geological summaries and eruption VEI."},
            {"name": "USGS ComCat", "url": "https://earthquake.usgs.gov/fdsnws/event/1/",
             "note": "Regional M4+ earthquakes since 2000 (tectonic context)."},
            {"name": "AWS Terrain Tiles", "url": "https://registry.opendata.aws/terrain-tiles/",
             "note": "Elevation and bathymetry (SRTM, GMTED2010, ETOPO1 and others) for the 3D terrain."},
            {"name": "PHIVOLCS earthquake information", "url": "https://earthquake.phivolcs.dost.gov.ph",
             "note": "Located earthquakes in and around the Philippines, 2018–present (monthly archives)."},
            {"name": "GEM Global Active Faults Database", "url": "https://github.com/GEMScienceTools/gem-global-active-faults",
             "note": "Active fault traces (Styron & Pagani 2020), CC BY-SA 4.0; our filtered copy is shared under the same licence."},
            {"name": "GeoNames", "url": "https://www.geonames.org",
             "note": "Philippine cities, towns and populations for the area lookup and impact estimates (CC BY 4.0)."},
            {"name": "IBTrACS v04r01 (NOAA NCEI)", "url": "https://www.ncei.noaa.gov/products/international-best-track-archive",
             "note": "West Pacific tropical cyclone tracks since 1980, including provisional tracks for the current season."},
            {"name": "GDACS", "url": "https://www.gdacs.org",
             "note": "Currently active tropical cyclones, forecast tracks and flood alerts."},
            {"name": "UP NOAH / DOST hazard maps (via BetterGov.ph)", "url": "https://huggingface.co/datasets/bettergovph/project-noah-hazard-maps",
             "note": "Flood (5- and 100-year rain), storm surge, landslide and debris-flow hazard. ODbL; our condensed grids are shared under the same licence."},
            {"name": "geoBoundaries (NAMRIA, PSA, OCHA)", "url": "https://www.geoboundaries.org",
             "note": "City and municipality boundaries (2020) for city-wide hazard ratings, CC BY 3.0 IGO."},
            {"name": "Copernicus / JRC river flood hazard maps", "url": "https://data.jrc.ec.europa.eu/collection/id-0054",
             "note": "Global river-flood extents, used where NOAH has no coverage (CC BY 4.0)."},
            {"name": "Dartmouth Flood Observatory", "url": "https://floodobservatory.colorado.edu/Archives/",
             "note": "Global Active Archive of Large Flood Events (G.R. Brakenridge): Philippine floods 1985–2021."},
            {"name": "NASA Global Landslide Catalog", "url": "https://data.nasa.gov",
             "note": "Recorded rainfall-triggered landslides in the Philippines."},
            {"name": "Open-Meteo / ERA5", "url": "https://open-meteo.com",
             "note": "Rain forecast for the flood watch (best-match weather models), and ERA5 rainfall history for the area lookup and the flood threshold check. Data CC BY 4.0; the free API tier is for non-commercial use."},
            {"name": "Copernicus Atmosphere Monitoring Service (CAMS)", "url": "https://atmosphere.copernicus.eu",
             "note": "Global air-quality forecast (fine particles, PM2.5) for the air page, read through Open-Meteo. Contains modified Copernicus Atmosphere Monitoring Service information."},
            {"name": "NASA FIRMS", "url": "https://firms.modaps.eosdis.nasa.gov",
             "note": "Fires and other heat sources detected by the VIIRS satellite instruments (NOAA-20, NOAA-21) over the last 7 days."},
            {"name": "Sentinel-2 cloudless 2016 by EOX", "url": "https://s2maps.eu",
             "note": "Satellite imagery (modified Copernicus Sentinel data 2016), CC BY 4.0."},
            {"name": "GMA News Online", "url": "https://www.gmanetwork.com/news/",
             "note": "Hazard headlines from public RSS feeds, linked to the original articles with credit."},
        ],
    })
    print(f"web data: {len(summaries)} volcanoes -> {WEB_DATA}")
