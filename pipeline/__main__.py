"""Command line entry point:  python -m pipeline <command> [options]

Commands
  index        Crawl the archive listing into data/index/issuances.csv
  fetch        Download raw HTML for every indexed issuance (resumable)
  status       Summarise fetch outcomes
  parse        Parse raw bulletins into data/processed/*.csv
  eruptions    Scrape the PHIVOLCS eruption-history catalog
  gvp          Download Smithsonian GVP volcano + eruption records
  quakes       Snapshot located volcanic earthquakes (recent window)
  usgs         Download USGS regional earthquake catalog
  phivolcs-eq  Download the PHIVOLCS earthquake catalog (2018-present)
  terrain      Download + stitch DEM terrain for the website
  model        Build features, fit + backtest the eruption risk index
  experiments  Compare feature sets, model families and horizons (out-of-sample)
  quake-model  Aftershock model + city exposure + backtests
  typhoons     IBTrACS tracks, GDACS active storms, exposure + backtest
  floods       JRC river-flood hazard grid (static)
  landslides   NASA landslide catalog (static)
  noah         UP NOAH flood / surge / landslide hazard grids (static; ~19 GB download)
  flood-events Dartmouth Flood Observatory historical floods, 1985-2021 (static)
  flood-watch  Forecast rain over every town + GDACS flood alerts (live)
  flood-test   Check the rain thresholds against recorded floods (ERA5 vs DFO; run once)
  air-watch    Haze from the air-quality model, fires seen from space, volcanic gas and wind (live)
  air-test     Check wind against observed plume drift, and what goes with vog at Taal (run once)
  admin        City/municipality boundaries + city-wide hazard shares (re-run after `noah`)
  health       Health facilities (OpenStreetMap + PhilHealth) and the hazards at each (--force: refetch now)
  health-test  Facility counts and well-known hospitals, to check by eye
  transport    Rail lines, stations and the EDSA busway from OpenStreetMap, flood hazard per station
               (--download: fetch the ~600 MB Geofabrik extract first; --build: skip the extract, rebuild only)
  places       GeoNames place search list (static)
  news         GMA News hazard headlines (RSS)
  archive      Write data/archive/MANIFEST.json (+ --release: mirror NOAH zips)
  faults       GEM active faults for the Philippines
  web-data     Export JSON for the website
  update       Daily incremental run: index -> fetch -> parse -> quakes -> model -> web-data
"""
from __future__ import annotations

import argparse
import sys


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(prog="pipeline", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)

    s = sub.add_parser("index")
    s.add_argument("--incremental", action="store_true", help="stop once a page has no new rows")
    s.add_argument("--rate", type=float, default=3.0, help="max requests/second")

    s = sub.add_parser("fetch")
    s.add_argument("--workers", type=int, default=4)
    s.add_argument("--rate", type=float, default=3.0, help="max requests/second")
    s.add_argument("--retry-failed", action="store_true", help="retry URLs that previously failed")
    s.add_argument("--force", action="store_true", help="re-download everything")
    s.add_argument("--only", help="substring filter on URL, e.g. old-bulletin or activity-tvo")
    s.add_argument("--limit", type=int)

    sub.add_parser("status")
    s = sub.add_parser("parse")
    s.add_argument("--full", action="store_true", help="re-parse every raw document from scratch")
    sub.add_parser("eruptions")
    sub.add_parser("gvp")
    sub.add_parser("quakes")
    sub.add_parser("usgs")
    s = sub.add_parser("phivolcs-eq")
    s.add_argument("--full", action="store_true", help="re-download every monthly page")
    s = sub.add_parser("terrain")
    s.add_argument("--only", help="volcano slug")
    sub.add_parser("model")
    sub.add_parser("experiments")
    sub.add_parser("quake-model")
    s = sub.add_parser("typhoons")
    s.add_argument("--full", action="store_true", help="re-download the full IBTrACS archive")
    sub.add_parser("floods")
    sub.add_parser("landslides")
    s = sub.add_parser("noah")
    s.add_argument("layers", nargs="*", help="flood100 flood5 surge4 debris landslide (default: all)")
    s.add_argument("--export-only", action="store_true", help="re-export grids from saved build state")
    sub.add_parser("flood-events")
    s = sub.add_parser("flood-watch")
    s.add_argument("--force", action="store_true", help="fetch even if the last run is still fresh")
    sub.add_parser("flood-test")
    s = sub.add_parser("air-watch")
    s.add_argument("--force", action="store_true", help="refetch the model grid even if the last copy is fresh")
    sub.add_parser("air-test")
    s = sub.add_parser("admin")
    s.add_argument("--download", action="store_true", help="re-download the boundaries")
    s = sub.add_parser("health")
    s.add_argument("--force", action="store_true", help="refetch the sources even if checked this month")
    sub.add_parser("health-test")
    s = sub.add_parser("transport")
    s.add_argument("--download", action="store_true", help="fetch the Geofabrik Philippines extract first")
    s.add_argument("--build", action="store_true", help="rebuild network.json from the committed extract only")
    sub.add_parser("places")
    sub.add_parser("news")
    s = sub.add_parser("archive")
    s.add_argument("--release", action="store_true", help="also upload NOAH zips to a GitHub Release")
    sub.add_parser("faults")
    sub.add_parser("web-data")
    sub.add_parser("update")

    a = p.parse_args(argv)

    if a.cmd == "index":
        from .scrape_index import crawl
        crawl(incremental=a.incremental, rate=a.rate)
    elif a.cmd == "fetch":
        from .scrape_bulletins import fetch_all
        fetch_all(workers=a.workers, rate=a.rate, retry_failed=a.retry_failed, force=a.force,
                  endpoint_filter=a.only, limit=a.limit)
    elif a.cmd == "status":
        from .scrape_bulletins import fetch_summary
        for k, v in fetch_summary().items():
            print(f"{k:40s} {v:>7d}")
    elif a.cmd == "parse":
        from .parse_bulletins import parse_all
        parse_all(full=a.full)
    elif a.cmd == "eruptions":
        from .scrape_eruptions import scrape
        scrape()
    elif a.cmd == "gvp":
        from .external_gvp import download
        download()
    elif a.cmd == "quakes":
        from .scrape_quakes import snapshot
        snapshot()
    elif a.cmd == "usgs":
        from .external_usgs import download
        download()
    elif a.cmd == "phivolcs-eq":
        from .scrape_phivolcs_eq import scrape as scrape_eq
        scrape_eq(full=a.full)
    elif a.cmd == "terrain":
        from .terrain import build
        build(only=a.only)
    elif a.cmd == "model":
        from .risk_model import run
        run()
    elif a.cmd == "experiments":
        from .experiments import run as run_experiments
        run_experiments()
    elif a.cmd == "typhoons":
        from .external_typhoons import active, download as dl_typhoons
        from .typhoon_hazard import run as run_typhoons
        dl_typhoons(full=a.full)
        active()
        run_typhoons()
    elif a.cmd == "floods":
        from .external_floods import build as build_floods
        build_floods()
    elif a.cmd == "landslides":
        from .external_landslides import download as dl_ls
        dl_ls()
    elif a.cmd == "noah":
        from .external_noah import LAYERS, build as build_noah, export as export_noah
        for layer in a.layers or list(LAYERS):
            (export_noah if a.export_only else build_noah)(layer)
    elif a.cmd == "admin":
        from .export_hazards import places as export_places
        from .external_admin import build as build_admin, download as dl_admin
        if a.download:
            dl_admin()
        build_admin()
        export_places()
    elif a.cmd == "flood-events":
        from .external_dfo import download as dl_dfo, export as export_dfo
        dl_dfo()
        export_dfo()
    elif a.cmd == "flood-test":
        from .floodwatch_backtest import export as export_test, run as run_test
        run_test()
        export_test()
    elif a.cmd == "flood-watch":
        from .external_floodwatch import export as export_watch, fetch as fetch_watch
        fetch_watch(force=a.force)
        export_watch()
    elif a.cmd == "air-watch":
        from .external_airwatch import export as export_air, fetch as fetch_air
        try:
            fetch_air(force=a.force)
        finally:
            export_air()                 # whatever parts were fetched are worth showing
    elif a.cmd == "air-test":
        from .airwatch_backtest import export as export_air_test, run as run_air_test
        run_air_test()
        export_air_test()
    elif a.cmd == "health":
        from .external_health import build, download

        download(force=a.force)
        build()
    elif a.cmd == "health-test":
        from .external_health import test

        test()
    elif a.cmd == "transport":
        from .transport import PBF, build, download, extract

        if a.download or (not a.build and not PBF.exists()):
            download()
        if not a.build:
            extract()
        build()
    elif a.cmd == "places":
        from .external_places import download as dl_places
        dl_places()
    elif a.cmd == "news":
        from .news_gma import fetch as fetch_news
        fetch_news()
    elif a.cmd == "archive":
        from .archive import manifest, release
        manifest()
        if a.release:
            release()
    elif a.cmd == "quake-model":
        from .quake_hazard import run as run_quakes
        run_quakes()
    elif a.cmd == "faults":
        from .external_faults import download as dl_faults
        dl_faults()
    elif a.cmd == "web-data":
        from .export_web import export
        from .export_quakes import export as export_quakes
        from .export_hazards import export as export_hazards
        export()
        export_quakes()
        export_hazards()
    elif a.cmd == "update":
        from .scrape_index import crawl
        from .scrape_bulletins import fetch_all
        from .parse_bulletins import parse_all
        from .scrape_quakes import snapshot
        from .risk_model import run
        from .export_web import export
        from .scrape_bulletins import probe_legacy
        from .scrape_eruptions import scrape as scrape_eruptions
        from .external_usgs import download as usgs

        steps = [
            ("index (recent months)", lambda: crawl(incremental=True)),
            ("fetch new issuances", fetch_all),
            ("probe legacy archive", probe_legacy),
            ("parse", parse_all),
            ("volcanic earthquakes", snapshot),
            ("eruption catalog", scrape_eruptions),
            ("USGS earthquakes", usgs),
            ("PHIVOLCS earthquakes", lambda: __import__("pipeline.scrape_phivolcs_eq", fromlist=["scrape"]).scrape()),
            ("earthquake model", lambda: __import__("pipeline.quake_hazard", fromlist=["run"]).run()),
            ("typhoon tracks (IBTrACS)", lambda: __import__("pipeline.external_typhoons", fromlist=["download"]).download()),
            ("active typhoons (GDACS)", lambda: __import__("pipeline.external_typhoons", fromlist=["active"]).active()),
            ("typhoon exposure", lambda: __import__("pipeline.typhoon_hazard", fromlist=["run"]).run()),
            ("flood watch (rain forecast)", lambda: __import__("pipeline.external_floodwatch", fromlist=["fetch"]).fetch()),
            ("air watch (haze, fires, volcanic gas)", lambda: __import__("pipeline.external_airwatch", fromlist=["fetch"]).fetch()),
            ("health facilities", lambda: __import__("pipeline.external_health", fromlist=["fetch"]).fetch()),
            ("GMA hazard headlines", lambda: __import__("pipeline.news_gma", fromlist=["fetch"]).fetch()),
            ("risk model", run),
            ("export web data", export),
            ("export earthquake data", lambda: __import__("pipeline.export_quakes", fromlist=["export"]).export()),
            ("export hazard data", lambda: __import__("pipeline.export_hazards", fromlist=["export"]).export()),
        ]
        # Steps whose failure is reported on the run page but does not fail the run: the site keeps
        # their last good data (and hides it once stale), so they must not block everything else.
        optional = {"flood watch (rain forecast)", "air watch (haze, fires, volcanic gas)", "health facilities"}
        failed = []
        for name, fn in steps:
            print(f"\n=== {name}")
            try:
                fn()
            except Exception as e:  # keep going: a flaky source shouldn't block the rest
                print(f"!!! {name} failed: {e!r}")
                if name in optional:
                    print(f"::warning title={name}::{e!r}")  # GitHub Actions annotation
                    continue
                failed.append(name)
                if name in ("parse", "risk model"):
                    break
        if failed:
            print("failed steps:", failed)
            return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
