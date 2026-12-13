# BANTAY: Philippine Hazard Watch

A 3D, satellite-view risk tracker for the Philippines across volcanoes, earthquakes,
typhoons, floods, landslides and air quality. The product name lives in `web/src/lib/brand.ts`.

- **Pipeline** (`pipeline/`, Python) that archives every PHIVOLCS volcano bulletin and
  earthquake, parses them into tidy tables, merges external catalogs, and scores a
  volcano risk index and aftershock outlooks that are backtested against history.
- **Website** (`web/`, Vite + React + React Three Fiber): streaming 3D terrain with
  Sentinel-2 imagery (zoom from the whole archipelago down to ~10 m), a page per
  volcano, an earthquake explorer with estimated shaking zones and hypocentres at true
  depth, a typhoon track explorer with storm replays, flood maps with a rain watch, an
  air page (haze, fires seen from space, volcanic gas), an **area lookup** that builds a
  hazard dossier for any town or clicked point, and methodology.

## Quick start

```bash
# Python 3.11+
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt

# Full history (first run: ~1 hour, polite 4 req/s to PHIVOLCS)
.venv/bin/python -m pipeline index      # archive listing -> data/index/issuances.csv
.venv/bin/python -m pipeline fetch      # raw HTML       -> data/raw/bulletins/ (resumable)
.venv/bin/python -m pipeline parse      # tables         -> data/processed/
.venv/bin/python -m pipeline eruptions  # PHIVOLCS eruption catalog
.venv/bin/python -m pipeline gvp        # Smithsonian GVP volcanoes + eruptions
.venv/bin/python -m pipeline usgs       # USGS regional earthquakes
.venv/bin/python -m pipeline quakes     # located volcanic earthquakes (rolling 2 weeks)
.venv/bin/python -m pipeline terrain    # DEM heightmaps -> web/public/terrain/
.venv/bin/python -m pipeline model      # features, fit, backtest
.venv/bin/python -m pipeline typhoons   # IBTrACS tracks, GDACS active storms, exposure backtest
.venv/bin/python -m pipeline web-data   # JSON -> web/public/data/

# Static hazard layers (run once; outputs are committed)
.venv/bin/python -m pipeline noah          # UP NOAH flood/surge/landslide grids (~20 GB download, ~1 h)
.venv/bin/python -m pipeline flood-events  # Dartmouth Flood Observatory floods, 1985-2021
.venv/bin/python -m pipeline admin         # city/municipality boundaries + city-wide hazard shares (after noah)
.venv/bin/python -m pipeline floods        # Copernicus/JRC river-flood fallback grid
.venv/bin/python -m pipeline landslides    # NASA Global Landslide Catalog
.venv/bin/python -m pipeline places        # GeoNames place search list
.venv/bin/python -m pipeline flood-test    # check the flood watch's rain thresholds against DFO floods (ERA5; ~10 min)

# Live flood watch (also part of `update`)
.venv/bin/python -m pipeline flood-watch   # rain fallen and forecast for every town + GDACS flood alerts (~4 min; --force to refetch early)
.venv/bin/python -m pipeline archive       # data/archive/MANIFEST.json (sources, licences, checksums)

# Live air watch (also part of `update`)
.venv/bin/python -m pipeline air-watch     # haze model grid, fires of the last 7 days, volcanic gas + wind (~1 min; --force to refetch the grid early)
.venv/bin/python -m pipeline health        # health facilities + PhilHealth levels + hazards at each (monthly; --force to refetch now)
.venv/bin/python -m pipeline transport     # rail + busway network from OpenStreetMap, flood hazard per station (--download / --build)
.venv/bin/python -m pipeline air-test      # check wind against PHIVOLCS's observed plume drift, and what goes with vog at Taal (~2 min)

# Website
cd web && npm install && npm run dev    # http://localhost:5173
```

## Keeping data current

`python -m pipeline update` is the incremental job: it re-reads only the most
recent months of the archive, downloads new issuances, snapshots located
earthquakes, refreshes the catalogs, re-scores the index and re-exports the site
data. Each step is isolated, so one flaky source doesn't stop the others from
running. The run is still marked failed, and a failed run commits nothing and does
not redeploy the site. The exceptions are the flood watch and the air watch, whose
failure is only a warning.

In production this runs every 3 hours on GitHub Actions:

| Workflow | When | What |
|---|---|---|
| `.github/workflows/update-data.yml` | every 3 hours (started by the timer below) + manual | runs `pipeline update`, commits changed data |
| `.github/workflows/deploy-site.yml` | after each successful data update and each push to `web/` | builds the site and publishes it to Cloudflare Pages |

The site is hosted on Cloudflare Pages. It moved there from GitHub Pages, which
allows about 100 GB of traffic a month; Cloudflare Pages lists no such limit. The
domain's DNS is on Cloudflare too: bantayph.app is a custom domain on the Pages
project (`bantayph`), and a redirect rule sends www.bantayph.app to it. The workflow
needs two repository secrets, `CLOUDFLARE_API_TOKEN` (a token with the account
permission *Cloudflare Pages: Edit*) and `CLOUDFLARE_ACCOUNT_ID`, and it creates the
Pages project on its first run. Any other static host works too: point it at `web/`
(build `npm run build`, output `dist`).

### The timer

GitHub's own scheduler has never started the update workflow in this repository,
although the workflow declares a schedule and manual runs work (other new
repositories have reported the same). So the timer lives outside GitHub:
`tools/aws-timer/template.yaml` is a CloudFormation template for a small scheduled
function that starts the workflow as the organisation's GitHub App every 3 hours,
at 10 past the hour (UTC). It skips a slot when a run started in the last 150
minutes, so it never doubles up with a manual run, or with GitHub's scheduler if
that starts working. It can email you when it cannot start the workflow or when
the previous update did not succeed.

To set it up: store the App's private key in AWS Systems Manager Parameter Store as
a SecureString named `/bantay/github-app-key`, then create a CloudFormation stack
from the template in the same region. The key is never in the template or the
repository. Everything fits in AWS's free allowances.

Checking that it works: the runs are listed under **Actions → Update data**; each
run that finds new data adds a `data: update <date> UTC` commit; and the site's
Methodology page shows "Data generated" at the bottom. To start a run by hand,
`git deploy update` (see `tools/deploy.py`).

Two limits worth knowing. The job stops after 45 minutes, and a run cut off that way
counts as cancelled, so the site is not redeployed. And GitHub checks only the first
300 changed files of a push against a workflow's path filter, so a very large push
may not trigger "Deploy site" even when `web/` changed: run `git deploy` afterwards.

The update job also refreshes typhoon tracks (IBTrACS, including provisional
tracks for the current season), active storms (GDACS), the flood watch (rain fallen
yesterday and forecast for the next 3 days at every town, from Open-Meteo, plus GDACS
flood alerts) and GMA News hazard headlines. The flood watch refetches at most every
5.5 hours (the weather models refresh every 6) to stay inside the free API allowance.
Each run appends its wetter towns to `data/raw/floodwatch/<year-month>.jsonl`, so the
forecasts can later be scored against what happened. If a run cannot reach the
forecast, the last one stays in place and the site hides it once it is 18 hours old.

The air watch has three parts, each kept from the last good run if its source fails:
the haze model grid (about 500 model squares near land, fetched at most every 11.5
hours because the model runs twice a day), fire detections (two small files, every
run) and the wind above each volcano that PHIVOLCS measures gas at (every run). With
the flood watch this stays under Open-Meteo's free allowance of 10,000 locations a day.

**Why it must run at least weekly:** the WOVOdat earthquake-location endpoint only
serves a rolling ~2-week window, so the permanent catalog in
`data/processed/volcanic_quakes.csv` only grows while the job keeps running.

## Data sources

| Source | Used for |
|---|---|
| [PHIVOLCS WOVOdat bulletins](https://wovodat.phivolcs.dost.gov.ph/bulletin/list-of-bulletin) | daily 24-hour bulletins, advisories, alert-level changes (2021–present) |
| [PHIVOLCS eruption history](https://wovodat.phivolcs.dost.gov.ph/volcan/erupt-history) | ground-truth eruption dates for backtesting |
| [PHIVOLCS located earthquakes](https://wovodat.phivolcs.dost.gov.ph/eqplotted/located) | 3D hypocentres |
| [Smithsonian GVP](https://volcano.si.edu) | volcano metadata, geological summaries, VEI, long-term eruption rates |
| [USGS ComCat](https://earthquake.usgs.gov/fdsnws/event/1/) | regional M4+ earthquakes |
| [AWS Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) | elevation + bathymetry, streamed in the browser (z5–z15) |
| [Sentinel-2 cloudless 2016 by EOX](https://s2maps.eu) | satellite imagery draped on terrain (CC BY 4.0; later EOX mosaics are CC BY-NC-SA) |
| [PHIVOLCS earthquake information](https://earthquake.phivolcs.dost.gov.ph) | located earthquakes 2018–present (~140k events) |
| [GEM Global Active Faults](https://github.com/GEMScienceTools/gem-global-active-faults) | active fault traces (CC BY-SA 4.0) |
| [GeoNames](https://www.geonames.org) | cities + population, place search (CC BY 4.0) |
| [IBTrACS v04r01](https://www.ncei.noaa.gov/products/international-best-track-archive) | typhoon tracks since 1980 (public domain) |
| [GDACS](https://www.gdacs.org) | currently active tropical cyclones |
| [UP NOAH hazard maps](https://huggingface.co/datasets/bettergovph/project-noah-hazard-maps) (via BetterGov.ph) | flood (5- and 100-year rain), storm surge, landslide and debris-flow hazard (**ODbL**) |
| [Copernicus/JRC river flood maps](https://data.jrc.ec.europa.eu/collection/id-0054) | fallback flood hazard where NOAH has no coverage (CC BY 4.0) |
| [geoBoundaries](https://www.geoboundaries.org) (NAMRIA, PSA, OCHA) | 1,647 city/municipality boundaries for city-wide ratings (CC BY 3.0 IGO) |
| [Dartmouth Flood Observatory](https://floodobservatory.colorado.edu/Archives/) | 185 large Philippine floods 1985–2021 with deaths and displaced (research use, with credit) |
| [NASA Global Landslide Catalog](https://data.nasa.gov) | 675 recorded Philippine landslides |
| [Open-Meteo](https://open-meteo.com) | rain forecast for the flood watch; ERA5 rainfall history for the area lookup and the flood threshold check; the CAMS air-quality grid and the wind above volcanoes for the air page (data CC BY 4.0; **free API tier is non-commercial**) |
| [Copernicus Atmosphere Monitoring Service](https://atmosphere.copernicus.eu) (via Open-Meteo) | global air-quality forecast: fine particles (PM2.5) for the air page (free with credit: "contains modified Copernicus Atmosphere Monitoring Service information") |
| [NASA FIRMS](https://firms.modaps.eosdis.nasa.gov) | VIIRS active fire detections of the last 7 days (NASA open data) |
| [GMA News Online](https://www.gmanetwork.com/news/) | hazard headlines from public RSS feeds: titles and links only, credited |
| [OpenStreetMap](https://www.openstreetmap.org/copyright) health facilities (HOT export on [HDX](https://data.humdata.org/dataset/hotosm_phl_health_facilities)) | positions of hospitals, infirmaries, health centres, barangay health stations, birthing homes and clinics (**ODbL**) |
| [OpenStreetMap](https://www.openstreetmap.org/copyright) rail and busway network ([Geofabrik](https://download.geofabrik.de/asia/philippines.html) extract) | LRT, MRT, PNR and EDSA Carousel lines and stations, and lines under construction (**ODbL**) |
| [PhilHealth accredited hospitals and infirmaries](https://www.philhealth.gov.ph/partners/providers/facilities/accredited/) | hospital level, beds and government or private, matched to OpenStreetMap by name within each town |

### Licensing to keep in mind

- **NOAH-derived grids are ODbL** (share-alike): the condensed grids in
  `web/public/data/hazard/noah_*` must stay under ODbL with attribution.
- **Imagery**: only EOX's *2016* Sentinel-2 mosaic is CC BY 4.0; later years are
  non-commercial (CC BY-NC-SA). Keep the 2016 layer if the site will ever be commercial.
- **Open-Meteo**'s free API is non-commercial; a commercial launch needs their paid
  plan or precomputed ERA5 rainfall.
- **GMA News**: headlines link to the original articles with credit. Their robots.txt
  disallows story pages and archives, so only the RSS feeds are read.
- **GEM faults** are CC BY-SA 4.0.
- **OpenStreetMap-derived data is ODbL** (share-alike): `web/public/data/health/` and
  `web/public/data/transport/` must stay under ODbL and credit "© OpenStreetMap contributors".

### Data preservation

Almost everything the site depends on is committed: raw downloads (`data/raw/`:
bulletins, eruption pages, PHIVOLCS quake pages, GVP, GEM faults, GeoNames, NASA
landslides, JRC flood tiles, DFO floods, IBTrACS as `.csv.xz`), processed tables
(`data/processed/`) and the site's data (`web/public/data/`), about 350 MB in total
with no file over 25 MB. If any upstream source disappears, the site and the models keep
working from the repo.

The one exception is the ~20 GB (299 files) of original UP NOAH province shapefiles, too large for
git. The condensed grids built from them are committed. The originals' SHA-256
checksums are in `data/archive/MANIFEST.json`, and
`python -m pipeline archive --release` uploads them as assets of a `noah-archive`
GitHub Release (needs the `gh` CLI and a pushed repo; each file is under the 2 GB asset
limit). The Open-Meteo rainfall in the area lookup is fetched live and isn't archived.

### Known gaps

- **Legacy archive (2000–2020) is mostly unavailable.** ~7,500 older issuances are
  listed in the archive. Until late 2026 `/bulletin/old-bulletin` returned HTTP 500 for
  every one. Since 1 Dec 2026 it answers, but unevenly: 689 Mayon bulletins (2000, 2001,
  2006, 2009) are served as PDFs, and the rest return a "File not Found" page with a
  normal success code. The PDFs are archived byte for byte in
  `data/raw/bulletins/old-bulletin/`. Nothing from this archive is parsed into the
  dataset or the risk model yet: the PDFs need their own parser, and the endpoint has
  served pages that do not match the index (a 2009 Mayon entry returning a 2017 Bulusan
  bulletin). The update job rechecks a few of the missing ones each run and fetches
  any that come back, at most 2,500 documents per run.
- **English bulletins start 13 Sep 2021**; earlier modern bulletins are Filipino
  only and are parsed in Filipino.
- **Daily bulletins exist mostly when a volcano is at Alert Level ≥ 1**, so quiet
  periods are under-observed. The model's limitations are listed on the site's
  Methodology page.

### TLS note

`wovodat.phivolcs.dost.gov.ph` does not send its intermediate certificate. Rather
than disabling verification, `pipeline/certs/` carries the public GlobalSign
intermediate, which is appended to certifi's bundle (`pipeline/http.py`).

## Earthquake layer (`/earthquakes`)

- **3D catalog:** ~60k PHIVOLCS hypocentres (M2.5+) at true depth beneath see-through terrain, with GEM active faults.
- **Aftershock outlook:** Reasenberg–Jones-style model with depth-dependent productivity, fitted to 123 Philippine
  M6+ sequences since 2000 (USGS). Leave-one-sequence-out backtest beats both climatology and generic global
  parameters (`python -m pipeline quake-model`). Live outlooks are issued for M6+ in the past 30 days and M7+ in
  the past year.
- **Cities:** historical strong-shaking events since 1900 and nearest active fault with a length-based magnitude
  estimate. A smoothed-seismicity probability model was built and tested pseudo-prospectively (train ≤1999,
  test 2000–) under three pre-specified variants; none beat a uniform forecast, so no city probabilities are
  published. The test results are shown on the page.

## Typhoon layer (`/typhoons`)

- **Tracks:** every West Pacific storm since 1980 from IBTrACS (995 storms, 531 typhoons), filterable by era and
  strength, with an animated replay of any storm. The home map shows the same tracks as a layer.
- **Exposure:** for each city, typhoons passing within 100 km per decade and the chance of at least one in a year.
  Backtest: rates fitted on 1980–2002 rank cities' 2003–2026 exposure with Spearman 0.84 and beat climatology on Brier
  score (`python -m pipeline typhoons`).
- **Active storms** come from GDACS and show as beacons with forecast tracks.

## Air (`/air`)

Three things from three kinds of source; none is a measurement at your door.

- **Haze:** PM2.5 from the Copernicus atmosphere model (CAMS global, 0.4° squares, about
  45 km), read through Open-Meteo's air-quality API for yesterday, today and about four
  days ahead, as each day's 24-hour average and worst hour. Graded with DENR's index bands
  (DAO 2020-14: 25, 35, 45, 55, 90 µg/m³). The model has **not** been checked against
  ground sensors in the Philippines yet (OpenAQ needs a free key); the page says so.
- **Fires:** NASA FIRMS VIIRS detections (NOAA-20, NOAA-21) of the last 7 days over land,
  low confidence dropped, heat within 6 km of an active volcano tagged as volcanic.
- **Volcanic gas:** PHIVOLCS's latest sulfur dioxide figure per volcano, the plume drift
  the bulletin reported, and a wedge of towns within 40 km downwind (45° either side)
  from a weather model's wind above the volcano. `python -m pipeline air-test` chose the
  wind height per volcano by comparing with PHIVOLCS's observed drift on about 4,600
  bulletin days since mid-2022: within 45° on 83% of days at Taal (surface wind), 90% at
  Mayon and 75% at Kanlaon (wind at 2,000 to 3,000 m), against 61 to 76% for "always the
  usual direction".
- **Vog at Taal:** PHIVOLCS noted vog in 126 of 1,993 Taal bulletins (2021 to 2024). 99%
  of those days had gas at 1,000 t/day or more, but so did most other days; what set vog
  days apart was calm air (4.6 km/h against 11.7). The page flags days with gas at or above
  1,000 t/day and a daily mean wind of 8 km/h or less: vog was noted on 29% of such days
  (10% of all days), and they cover 96% of vog days. The haze model is somewhat hazier on
  vog days but does not track Taal's gas, so the haze map is not a vog map.

## Health (`/health`)

Hospitals and health centres, and the hazards each one sits in. No public list gives both
where every hospital is and what kind it is, so two are joined:

- **Where:** OpenStreetMap health facilities, from the Humanitarian OpenStreetMap Team's
  monthly export on HDX. Pharmacies, dentists and doctors' offices are left out; a place
  mapped as both a point and a building is kept once.
- **What kind:** PhilHealth's list of accredited hospitals and infirmaries (a PDF, refreshed
  about quarterly), parsed with `pdfplumber`. It has level, beds and government or private,
  but no coordinates, so each entry is matched to a mapped facility in the same town by
  name. The town's own name and filler words ("hospital", "medical center") are ignored,
  type words ("General", "Doctors") must agree, and the best pairs are taken first. Of
  1,934 entries in the September 2026 list, about 1,330 are matched, about 590 are not on
  OpenStreetMap yet and are drawn as hollow rings at their town's centre (their hazards
  are not rated, and they are left out of "nearest" distances), and about 10 cannot be
  placed. `python -m pipeline health-test` prints counts and well-known hospitals to check.
- **Hazards:** each mapped facility gets the ratings a clicked point gets in the area
  lookup, from the land within 1 km (UP NOAH flood in a 100-year and a 5-year rain, storm
  surge, landslide and debris flow; PHIVOLCS Permanent Danger Zones; distance to GEM active
  faults). Terrain steepness, added in the browser for the area lookup, is not included.
- **Refresh:** the `health facilities` step of `pipeline update` checks both sources at most
  every 30 days and rebuilds only when one changed. It is optional: a failure is a warning.
- **Not shown:** waiting times, free beds and quality of care, which nothing public reports.
  The DOH National Health Facility Registry would be the better master list, but its site
  refuses automated downloads (see `docs/health-and-transport-plan.md`).

The area lookup gains a "Nearest care" section: the nearest hospital, level 2 or 3, level 3
and government hospital in a straight line, with any hazard the hospital sits in.

## Transport (`/transport`)

Metro Manila's rail lines and busway, and which stations sit in flood-prone land. This is the
first phase of the transport plan in `docs/health-and-transport-plan.md`; live road congestion
and trains at timetable positions are later phases.

- **Network:** OpenStreetMap route relations for light rail, metro and train services, plus the
  EDSA Carousel bus route, read from Geofabrik's Philippines extract with `pyosmium` (the filter
  runs inside libosmium, so the whole country takes about 15 seconds). The 600 MB extract stays
  in `data/.cache/osm/` (not committed); the 1 MB of routes, tracks and stops kept from it is
  committed as `data/raw/osm/transport.json`.
- **In service or not:** a route counts as running only if most of its track is active rail.
  OpenStreetMap keeps routes on PNR's Metro Manila line, suspended since March 2024 for the
  North-South Commuter Railway works, with that track retagged as abandoned, so they drop out.
  Lines being built (MRT-7, the Metro Manila Subway, the North-South Commuter Railway, the
  LRT-1 Cavite extension) are drawn dashed without stations.
- **Stations:** each route's stops in order, matched to the station node of the same name
  nearby and merged across directions. Each gets flood ratings within 1 km (100-year and 5-year
  rain, storm surge) on the area lookup's scale.
- **Refresh:** by hand, `python -m pipeline transport --download` (the network changes rarely);
  `--build` rebuilds the ratings from the committed extract.
- **Not shown:** live train or bus positions (no public feed exists) and webcams (no
  permission to reuse the feeds).

## Town pages and search engines (`/town/<slug>`, `/towns`)

Every city and municipality has its own page in each language (about 4,900 pages), so search
engines can find a town's hazards. The addresses are fixed in `web/public/data/admin/slugs.json`
(`python -m pipeline.towns`; existing slugs are never changed, new towns get new ones). In the
browser a town page is the area lookup opened on that town.

`web/scripts/route-pages.mjs` writes each page's title, description and readable text from the
same data and scales the area lookup uses: flood and landslide ratings, typhoons per decade
within 100 km, the nearest active fault and volcano, hospitals and how many flood often, and
rail stations. Only slow-changing data goes in, so the pages stay the same between data
deploys. `/towns` lists them all by province, and every page links to it.

A town's page also carries what its dossier's ratings do not say: the strongest typhoons to pass
within 100 km, the earthquakes that shook it hardest, the large floods on record that reached it,
and links to its province, its nearest fault and its neighbours.

## Reading pages: provinces, faults, storms and earthquakes

Pages people search for by name, each in the three languages, written by `web/scripts/articles.mjs`
(called from `route-pages.mjs`):

| Address | What it is | How many |
|---|---|---|
| `/province/<slug>`, `/provinces` | every town of a province ranked by flood-prone land, with its faults, strongest storms and earthquakes | 84 |
| `/fault/<slug>`, `/faults` | a named active fault: length, how it moves, the towns nearest its trace, earthquakes near it | 115 |
| `/typhoon/<slug>`, `/storms` | a named storm whose centre came within 200 km of a town at tropical-storm strength: track, peak winds, the towns and provinces it passed | 335 |
| `/earthquake/<slug>`, `/strong-earthquakes` | an earthquake of magnitude 5 or more since 2018 (PHIVOLCS), or 6.5 or more since 1901 (USGS): estimated shaking by town, the earthquakes that followed, the nearest fault | 891 |
| `/latest-earthquakes` | PHIVOLCS's list for the last 7 days, refreshed with every data update | 1 |

**One text, shown twice.** Each page's text is plain HTML inside `<article data-article>` in the page
file, where search engines and link previews read it without running the app. The app keeps that
HTML before React starts (`web/src/lib/article.ts`) and shows it as it is
(`web/src/components/Article.tsx`), on these pages and under the ratings in a town's dossier. So a
visitor and a search engine read the same words and follow the same links, and nothing is written
twice. Moving between these pages inside the app fetches the next page's file and takes the text
from it. The small maps are one shared outline (`/ph-outline.svg`) that each page zooms into.

**Addresses never change once published.** A province's and a fault's come from its name, a storm's
from its name and season (`haiyan-2013`). An earthquake's is its Philippine date and time and the
nearest town's province (`2023-12-02-2237-surigao-del-sur`; the magnitude is left out because it is
the figure most often revised). `pipeline/quake_pages.py` keeps the register in
`web/public/data/quakes/events.json`, which is committed: each run keeps the address of every
earthquake it can still find, even if PHIVOLCS has revised its time, place or size, and an
earthquake with a page keeps it while the catalogue still lists it at magnitude 4.5 or more. It
runs at the end of the earthquake export, so the data update adds new earthquakes by itself.

The site is at about 16,400 files of the 20,000 Cloudflare Pages allows on the free plan. Each new
earthquake or storm page is three files (one per language); they share their section's share image.

Each page also gets its own share image (1200 x 630) in its language, so a link posted to Facebook
or Messenger shows that town, volcano or section: `web/scripts/og-images.mjs` draws it as SVG
(Geist fonts under the SIL Open Font License, in `web/scripts/fonts/`; the island outline is
`web/scripts/og-outline.json`, from `python -m pipeline.towns`), renders it with resvg and reduces it
to a palette PNG with sharp (about 30 kB). Images are cached by content in `web/.og-cache`, which
the deploy workflow keeps between runs, so a data deploy only draws images whose page changed.
The home page keeps its designed `og.jpg`.

**Hazard cards for other websites (`/widgets`, `/embed`).** Councils, schools, resorts, property
sites and news pages can paste a small card for a town (flood and landslide ratings, typhoons, the
nearest fault) or a volcano (current alert level and eruption risk), in any of the three
languages, dark or light. `/widgets` builds the code: an iframe of
`/embed?town=<slug>&lang=tl&theme=light` (or `?volcano=<slug>`) and a plain link under it to the
town or volcano page, which is what counts as a link to this site. The card page is built from
`web/scripts/embed.html`; it loads only `/data/embed/towns.json` (written by `route-pages.mjs`
with the town pages' figures) or `/data/volcanoes.json`, and sets no cookies and runs no
analytics. The area lookup and every volcano page link to `/widgets`.

After each deploy, `web/scripts/indexnow.mjs` compares the sitemap that was live with the new one
and submits new or changed pages to IndexNow (Bing and others; the key file is
`web/public/<key>.txt`). Google reads the sitemap; register the site in Google Search Console to
see which pages it indexes.

## Area lookup (`/place`)

Search a town (GeoNames places plus every official city/municipality name) or
double-click the map. The camera runs a satellite "acquisition" sequence down to the
target, then a dossier rates five hazards on one plain scale (Very low, Low, Moderate, High, Very
high; the eruption risk index uses the same five words). The ratings are the card: each one opens
to its evidence in place, and air, nearest care and news open the same way below them; the open rows
are remembered for the place while the tab is open.

**Scope.** A search for a city or municipality is judged across the whole municipality
(its boundary is drawn on the map): flood and landslide ratings use the share of the
municipality's land in each NOAH hazard class. A clicked point or a barangay is judged
within 1 km. This matters: GeoNames puts Antipolo on its western lowland edge beside the
Marikina River, where land floods, while 88% of the city sits above the 100-year flood
zone. City-wide, Antipolo rates Low for flooding and Marikina Very high.

| Hazard | Evidence |
|---|---|
| Flooding | NOAH flood hazard within 2 km for 5- and 100-year rain, storm-surge zone, DFO historical floods over the area, ERA5 rainfall extremes (JRC fallback outside NOAH coverage) |
| Landslide | NOAH landslide and debris-flow zones, slope from 3×3 z13 terrain tiles, NASA recorded slides within 25 km |
| Typhoon | typhoons within 100 km since 1980, by month, strongest and most recent; rated against the national spread (under 1 a decade Very low, 1 Low, 3 Moderate, 4.5 High, 5.5 or more Very high) |
| Earthquake | estimated intensity VI+ events since 1901 (Atkinson & Wald 2007, with a finite-rupture distance correction), nearest GEM fault |
| Volcanic | nearest volcanoes, Permanent Danger Zones, current risk index |

The levels are transparent indicator thresholds (in `web/src/lib/hazards.ts`), not
probabilities. Official assessments: PHIVOLCS HazardHunterPH, MGB geohazard maps, PAGASA.

**National comparison.** Under each rating, one short label says where the place stands among
all 1,646 cities and municipalities: "Top 4% nationwide" (among the most exposed quarter of towns),
"Lowest 12% nationwide" (the least exposed quarter) or "Typical nationwide"; its tooltip gives the
place's figure, its exact standing and the national median. The build writes every town's figure,
sorted, to `/data/benchmarks.json` (`route-pages.mjs`, about 7 kB compressed);
`web/src/lib/benchmarks.ts` ranks against it. Each label compares the figure the rating rests on, so
the two never point opposite ways: typhoons a decade, strong-shaking events (fault distance only
nudges the earthquake rating, so it gets its own label in the Earthquakes section), the flood map
that set the flood rating (100-year rain, 5-year rain or storm surge, the last against towns with
surge maps only), mapped landslide-prone land, and distance to the nearest volcano. A label that
would still contradict the rating (Low in the top quarter, High in the lowest) is left out. A
clicked point is ranked on its own typhoon, shaking and volcano figures, and shown its whole town's
flood and landslide standing. Towns without a UP NOAH map get no flood label.

## The risk index

Probability that an eruption starts within 30 days, combining the volcano's
long-term eruption frequency with today's bulletin signals measured against its
own trailing 6-month baseline (earthquake rate and trend, tremor, SO₂ level and
drops, plume height, inflation, rockfalls, crater glow, recent eruptions and ash
emissions, alert level, nearby large earthquakes).

The production model averages an L2-regularised logistic regression with per-volcano
baselines and gradient-boosted trees. It beat each alone, and simpler baselines (alert level
only, persistence, background rate), under leave-one-(volcano, year)-out cross-validation
(`python -m pipeline experiments`). Each volcano page shows counterfactual drivers (how the
odds change if one signal returns to normal). Event-level lead times are reported for every
eruption onset. Results are in `data/processed/model_report.json` and on `/methodology`.

It is an independent research tool, **not an official forecast**. PHIVOLCS
alert levels and advisories are authoritative.

## Languages

The site is in English, Tagalog (`/tl/...`) and Bisaya (`/ceb/...`), each with its own pages so
shared links and search results open in the right language. English text in the code is the
source: every phrase goes through `t()` or `tx()` (`web/src/lib/i18n.tsx`) and is looked up in
`web/src/i18n/tl.json` or `ceb.json`, falling back to English. After changing any text, run
`npm run i18n` in `web/` to list what still needs translating. Dates, units, map readouts and
text that comes from the data (PHIVOLCS bulletins, place names) stay in English. The translations
have not yet been reviewed by native speakers; corrections are welcome.

## Layout

```
pipeline/            Python data pipeline (python -m pipeline <command>)
  scrape_index.py    archive listing crawler (month windows: fast on the server)
  scrape_bulletins.py resumable, rate-limited downloader + legacy archive probe
  parse_bulletins.py / normalize.py   HTML -> tables -> numeric features
  scrape_eruptions.py PHIVOLCS eruption catalog (expands multi-event sequences)
  scrape_quakes.py   located volcanic earthquakes snapshot
  external_gvp.py / external_usgs.py  external catalogs
  terrain.py         DEM heightmaps for the 3D scenes
  risk_model.py      features, model, backtest
  quake_hazard.py    aftershock model, city exposure, backtests
  external_typhoons.py / typhoon_hazard.py   IBTrACS + GDACS, exposure, backtest
  external_noah.py   UP NOAH shapefiles -> 550 m hazard-share grids
  external_dfo.py / external_floods.py / external_landslides.py   flood + landslide catalogs
  external_floodwatch.py / floodwatch_backtest.py   live rain watch + its check against past floods
  external_airwatch.py / airwatch_backtest.py       haze model, fires, volcanic gas + wind; checks against observed plume drift and vog days
  external_health.py   health facilities (OpenStreetMap + PhilHealth list) and the hazards at each
  transport.py         rail lines, stations and the EDSA busway (OpenStreetMap) and the flood hazard per station
  towns.py             fixed web addresses for every city and municipality (/town/<slug>)
  external_places.py / news_gma.py   place search, GMA headlines
  archive.py         source manifest + NOAH release mirror
  export_web.py / export_quakes.py / export_hazards.py   JSON for the site
data/index/          archive index + fetch log
data/raw/            original downloads (committed, except NOAH zips)
data/processed/      analysis-ready CSV/JSON (committed)
data/archive/        MANIFEST.json: every source, licence, size, checksums
web/                 the website
tools/push.py        `git publish`: push as the organisation's GitHub App
tools/deploy.py      `git deploy [update]`: start the deploy or the data update as the App
tools/aws-timer/     CloudFormation template for the timer that starts the data update
```
