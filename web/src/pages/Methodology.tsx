import { scaleLinear } from "d3-scale";
import { line } from "d3-shape";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import type { Manifest, ModelReport, QuakeSummary } from "../lib/data";
import { loadManifest, loadModel, loadQuakeSummary } from "../lib/data";
import type { FloodBacktest, TyphoonSummary } from "../lib/hazards";
import { loadFloodBacktest, loadTyphoonSummary } from "../lib/hazards";
import type { AirBacktest } from "../lib/air";
import { COMPASS_NAME, loadAirBacktest, windHeight } from "../lib/air";
import { Term } from "../components/bits";
import { GLOSSARY } from "../lib/glossary";
import { fmtDate } from "../lib/format";
import { useSize } from "../lib/useSize";
import { IS_PHONE } from "../lib/device";
import PAGES from "../lib/pages.json";
import { t, tk, tx } from "../lib/i18n";

/* Ten headline metrics fill two even rows; this one repeats what "Onsets flagged" and the High-band cards already show. */
const HIDDEN_METRICS = new Set(["Onsets preceded by a High score (30 days)"]);
const PHONE_ONSETS = 10;

export function Methodology() {
  const [m, setM] = useState<ModelReport | null>(null);
  const [man, setMan] = useState<Manifest | null>(null);
  const [qs, setQs] = useState<QuakeSummary | null>(null);
  const [ts, setTs] = useState<TyphoonSummary | null>(null);
  const [fb, setFb] = useState<FloodBacktest | null>(null);
  const [ab, setAb] = useState<AirBacktest | null>(null);
  const [allOnsets, setAllOnsets] = useState(!IS_PHONE); // phones start with the most recent
  useEffect(() => {
    loadModel().then(setM).catch(() => null);
    loadManifest().then(setMan).catch(() => null);
    loadQuakeSummary().then(setQs).catch(() => null);
    loadTyphoonSummary().then(setTs).catch(() => null);
    loadFloodBacktest().then(setFb).catch(() => null);
    loadAirBacktest().then(setAb).catch(() => null);
    document.title = t(PAGES.methodology.title);
    window.scrollTo(0, 0);
    // a link such as /methodology#air opens at that section, once the page above it has loaded
    const id = window.location.hash.slice(1);
    const jump = () => { if (id) document.getElementById(id)?.scrollIntoView(); };
    const timers = [window.setTimeout(jump, 500), window.setTimeout(jump, 1600)];
    return () => timers.forEach((x) => window.clearTimeout(x));
  }, []);

  return (
    <div className="method">
      <section className="page-section" style={{ paddingTop: 120 }}>
        <div className="eyebrow">{t("Methodology")}</div>
        <h1 className="method-title">{t("How each hazard is measured, and how well it holds up")}</h1>
        <p className="lede wide">{tx("Every figure on this site comes from public data. Every forecast was tested against history it had not seen, and where a model failed that test we publish the record instead of a probability. These are independent estimates, not official forecasts. <b>PHIVOLCS (volcanoes, earthquakes) and PAGASA (typhoons, floods) are the authoritative sources for decisions about safety.</b>")}</p>
        <div className="method-hz">
          <a href="#volcano" className="card">
            <div className="eyebrow">{t("Volcanoes")}</div>
            <b>{t("30-day eruption probability")}</b>
            <p>{t("Bulletin signals against each volcano's own baseline; two models averaged.")}</p>
            <span className="mono">{m
              ? tx("Held-out {rocAuc} {value} · details below ↓", { rocAuc: <G inLink k="ROC AUC" />, value: Number(m.metrics["ROC AUC"]).toFixed(2) })
              : t("Backtested · details below ↓")}</span>
          </a>
          <Link to="/earthquakes" className="card">
            <div className="eyebrow">{t("Earthquakes")}</div>
            <b>{t("Aftershock outlooks and shaking estimates")}</b>
            <p>{tx("{reasenbergJones} model fitted to Philippine sequences. Shaking zones from {atkinsonWald} with a <rupture>finite-rupture distance</rupture>. A city probability model failed its <forward>forward test</forward>, so it is not published.", {
              reasenbergJones: <G inLink k="Reasenberg–Jones" />, atkinsonWald: <G inLink k="Atkinson & Wald (2007)" />,
            }, {
              rupture: (c) => <G inLink k="finite-rupture distance">{c}</G>, forward: (c) => <G inLink k="forward test">{c}</G>,
            })}</p>
            <span className="mono">{qs ? t("Backtested on {n} M6+ sequences →", { n: qs.aftershock.backtest.sequences }) : t("Backtested →")}</span>
          </Link>
          <Link to="/typhoons" className="card">
            <div className="eyebrow">{t("Typhoons")}</div>
            <b>{ts
              ? (() => { const [a, b] = ts.years.split("–").map(Number); return t("Exposure from {n} seasons of tracks", { n: b - a + 1 }); })()
              : t("Exposure from decades of tracks")}</b>
            <p>{tx("Typhoons passing within {km} km of each place, per decade, from {ibtracs} best tracks.", { km: ts?.radiusKm ?? 100, ibtracs: <G inLink k="IBTrACS" /> })}</p>
            <span className="mono">{ts
              ? tx("Rates from {train} ranked {test} exposure at {rho} = {value} →", { train: ts.backtest.train, test: ts.backtest.test, rho: <G inLink k="ρ" />, value: ts.backtest.spearman.toFixed(2) })
              : t("Backtested →")}</span>
          </Link>
          <a href="#floods" className="card">
            <div className="eyebrow">{t("Floods")}</div>
            <b>{t("Hazard maps plus a rain watch")}</b>
            <p>{tx("Flood-prone land from <noah>UP NOAH hazard maps</noah>, and rain fallen or forecast, read against PAGASA's rainfall classes. A watch on rain, not a forecast of floods.", {}, { noah: (c) => <G inLink k="UP NOAH">{c}</G> })}</p>
            <span className="mono">{fb ? t("Thresholds checked on {n} recorded floods · details below ↓", { n: fb.events }) : t("Checked on recorded floods · details below ↓")}</span>
          </a>
          <Link to="/place" className="card">
            <div className="eyebrow">{t("Area lookup")}</div>
            <b>{t("Five indicator levels for any place")}</b>
            <p>{tx("Flood, storm-surge and landslide zones from <noah>UP NOAH hazard maps</noah>, judged across a whole city or municipality (or within 1 km of a clicked point), plus catalogs of past floods, slides, storms and quakes. <fixed>Fixed thresholds</fixed>, not probabilities.", {}, {
              noah: (c) => <G inLink k="UP NOAH">{c}</G>, fixed: (c) => <G inLink k="Fixed thresholds">{c}</G>,
            })}</p>
            <span className="mono">{t("Search a town →")}</span>
          </Link>
        </div>
      </section>

      <section className="page-section" id="volcano" style={{ paddingBottom: 0 }}>
        <div className="eyebrow">{t("Volcanoes")}</div>
        <h2 style={{ margin: "6px 0 8px" }}>{t("The volcano risk index")}</h2>
        <p className="lede wide">{t("The index estimates the chance that a new eruption begins within the next {n} days.", { n: m?.horizonDays ?? 30 })}</p>
      </section>

      <section className="page-section">
        <div className="method-grid">
          <div>
            <h3>{t("1 · Long-term background")}</h3>
            <p>{t("Each volcano starts from its own eruption frequency over recent centuries, using the PHIVOLCS eruption-history catalog and the Smithsonian Global Volcanism Program. A volcano that erupts every few years starts higher than one quiet for centuries. For the {n} volcanoes without daily bulletins, this is the whole index.", { n: man ? 24 - 5 : 19 })}</p>
          </div>
          <div>
            <h3>{t("2 · Today's signals, against the volcano's own normal")}</h3>
            <p>{tx("For Mayon, Taal, Kanlaon, Bulusan and Pinatubo, each daily bulletin is parsed into numbers: volcanic earthquake counts, tremor, rockfalls, sulfur dioxide flux, plume height, ground deformation and the alert level. Each signal is compared with that volcano's <base>trailing 6-month baseline</base>, so 50 earthquakes means something different at Taal than at Mayon.", {}, {
              base: (c) => <G k="baseline">{c}</G>,
            })}</p>
          </div>
          <div>
            <h3>{t("3 · Two models, averaged")}</h3>
            <p>{tx("A <logistic>regularised logistic regression</logistic> with a baseline for each volcano, and <trees>gradient-boosted decision trees</trees> that can capture interactions between signals. Their average beat either alone on every <oos>out-of-sample</oos> measure. Each volcano page shows which signals are moving its index: how much the <odds>odds</odds> would change if that signal returned to normal. The probability is mapped to a 0–100 score and five <bands>bands</bands>.", {}, {
              logistic: (c) => <G k="regularised logistic regression">{c}</G>, trees: (c) => <G k="gradient-boosted decision trees">{c}</G>,
              oos: (c) => <G k="out-of-sample">{c}</G>, odds: (c) => <G k="odds">{c}</G>, bands: (c) => <G k="bands">{c}</G>,
            })}</p>
          </div>
          <div>
            <h3>{t("4 · Tested on eruptions it never saw")}</h3>
            <p>{tx("The model is evaluated by <loo>leaving out one eruption sequence at a time</loo>: it is fitted on everything else, then scored on the held-out period day by day, using only information published before each day. Results below.", {}, {
              loo: (c) => <G k="leave-one-out">{c}</G>,
            })}</p>
          </div>
        </div>
      </section>

      {m && (
        <>
          <section className="page-section">
            <div className="section-head">
              <div>
                <div className="eyebrow">{t("Backtest")}</div>
                <h2>{t("Held-out performance")}</h2>
                <p>{trainedOn(m.trainedOn)}</p>
              </div>
            </div>
            <div className="grid-tiles metric-tiles">
              {Object.entries(m.metrics).filter(([k]) => !HIDDEN_METRICS.has(k)).map(([k, v]) => (
                <div className="card tile" key={k}>
                  <div className="label"><G k={k} /></div>
                  <div className="value">{typeof v === "number" ? (Math.abs(v) < 1 && v !== 0 ? v.toFixed(2) : v.toLocaleString()) : metricText(v)}</div>
                </div>
              ))}
            </div>
            {Object.keys(m.baselines).length > 0 && (
              <div className="card" style={{ marginTop: 16, padding: 18, overflowX: "auto" }}>
                <div className="eyebrow" style={{ marginBottom: 10 }}>{t("Compared with simpler approaches")}</div>
                <table className="data-table">
                  <thead>
                    <tr><th>{t("Approach")}</th>{Object.keys(Object.values(m.baselines)[0]).map((c) => <th key={c}><G k={c} /></th>)}</tr>
                  </thead>
                  <tbody>
                    {Object.entries(m.baselines).map(([name, row]) => (
                      <tr key={name}><td><G k={name} /></td>{Object.values(row).map((v, i) => <td key={i} className="tabular">{typeof v === "number" ? v.toFixed(3) : v}</td>)}</tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <div className="two-charts">
              <div className="card" style={{ padding: 18 }}>
                <div className="eyebrow"><G k={tk("ROC curve")} /></div>
                <p className="muted" style={{ fontSize: 13, margin: "6px 0 10px" }}>{t("Share of pre-eruption days flagged vs. share of quiet days flagged, across all thresholds.")}</p>
                <XYChart points={m.roc.map((p) => ({ x: p.fpr, y: p.tpr }))} xLabel={t("False alarm rate")} yLabel={t("Detection rate")} label={t("Detection rate against False alarm rate")} kind="line" />
              </div>
              <div className="card" style={{ padding: 18 }}>
                <div className="eyebrow"><G k={tk("Calibration")} /></div>
                <p className="muted" style={{ fontSize: 13, margin: "6px 0 10px" }}>{t("When the model says X%, how often did an eruption follow? Points on the diagonal are well calibrated.")}</p>
                <XYChart points={m.calibration.map((c) => ({ x: c.predicted, y: c.observed, n: c.n }))} xLabel={t("Predicted probability")} yLabel={t("Observed frequency")} label={t("Observed frequency against Predicted probability")} kind="dots" />
              </div>
            </div>
          </section>

          <section className="page-section">
            <div className="section-head">
              <div>
                <div className="eyebrow">{t("Event by event")}</div>
                <h2>{t("Every eruption onset in the test period")}</h2>
                <p>{tx("<lead>Lead time</lead> is how many days before onset the index first entered the Elevated band (score ≥ 40) and stayed there.", {}, { lead: (c) => <G k="Lead time">{c}</G> })}</p>
              </div>
            </div>
            <div className="card" style={{ padding: 6, overflowX: "auto" }}>
              <table className="data-table events">
                <thead>
                  <tr><th>{t("Volcano")}</th><th>{t("Onset")}</th><th>{t("Type")}</th><th><G k={tk("Peak score in prior 30 days")} /></th><th><G k={tk("Alert level the day before")} /></th><th><G k={tk("Lead time")} /></th><th><G k={tk("Flagged")} /></th></tr>
                </thead>
                <tbody>
                  {(allOnsets ? m.events : m.events.slice(-PHONE_ONSETS)).map((e, i) => (
                    <tr key={i}>
                      <td>{e.volcano}</td>
                      <td className="mono">{fmtDate(e.date)}</td>
                      <td>{t(e.kind)}</td>
                      <td className="tabular">{e.maxScoreBefore != null ? Math.round(e.maxScoreBefore) : t("n/a")}</td>
                      <td className="tabular">{e.alertBefore ?? t("n/a")}</td>
                      <td className="tabular">{e.leadDays != null ? t("{n} days", { n: e.leadDays }) : t("n/a")}</td>
                      <td>{e.detected ? t("Yes") : t("No")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!allOnsets && m.events.length > PHONE_ONSETS && (
              <button className="btn more-list" style={{ marginTop: 10 }} onClick={() => setAllOnsets(true)}>
                {t("Show all {n} onsets", { n: m.events.length })}
              </button>
            )}
          </section>

          {m.experiments && (
            <section className="page-section">
              <div className="section-head">
                <div>
                  <div className="eyebrow">{t("Model selection")}</div>
                  <h2>{t("What was tried, and what earned its place")}</h2>
                  <p>{tx("Every alternative is scored the same way: <oos>out-of-sample</oos>, <loo>one volcano-year held out at a time</loo>.", {}, {
                    oos: (c) => <G k="out-of-sample">{c}</G>, loo: (c) => <G k="leave-one-out">{c}</G>,
                  })}</p>
                </div>
              </div>
              <ExpTable title={t("Which signals add skill?")} rows={m.experiments.featureSets} omit={["C"]} />
              <ExpTable title={t("Model family")} rows={m.experiments.modelFamilies} />
              <ExpTable title={t("Forecast horizon")} rows={m.experiments.horizons} />
              <ExpTable title={t("By volcano (full model)")} rows={m.experiments.perVolcano} />
            </section>
          )}

          <section className="page-section">
            <div className="section-head"><div><div className="eyebrow">{t("Signals")}</div><h2>{t("Logistic component terms")}</h2>
              <p>{t("The linear half of the model, shown for transparency. The tree half has no simple coefficients.")}</p></div></div>
            <div className="card" style={{ padding: 6, overflowX: "auto" }}>
              <table className="data-table">
                <thead><tr><th>{t("Signal")}</th><th><G k={tk("Effect on odds (per unit)")} /></th><th>{t("What it measures")}</th></tr></thead>
                <tbody>
                  {m.features.filter((f) => !f.key.startsWith("vol_")).map((f) => (
                    <tr key={f.key}><td>{t(f.label)}</td><td className="tabular">{f.coef >= 0 ? "+" : "−"}{Math.abs(f.coef).toFixed(2)} ({Math.exp(f.coef).toFixed(2)}×)</td><td className="muted">{t(f.description)}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="page-section">
            <div className="section-head"><div><div className="eyebrow">{t("Limitations")}</div><h2>{t("What to keep in mind")}</h2></div></div>
            <ul className="notes">{m.notes.map((n, i) => <li key={i}>{t(n)}</li>)}</ul>
          </section>
        </>
      )}

      <section className="page-section" id="floods">
        <div className="section-head">
          <div>
            <div className="eyebrow">{t("Floods")}</div>
            <h2>{t("Flood maps and the rain watch")}</h2>
            <p>{t("Two different things are shown, and they answer different questions. The hazard maps say where water can reach. The rain watch says where heavy rain is forecast. Neither is a flood forecast.")}</p>
          </div>
        </div>
        <div className="method-grid">
          <div>
            <h3>{t("Hazard maps: where water can reach")}</h3>
            <p>{t("The UP NOAH maps simulate floods from a 5-year and a 100-year rain, and a storm surge above 4 m, over detailed terrain. For each city and municipality we measure the share of land flooded to medium depth or worse. A town counts as flood-prone when its rating on the area lookup's scale is High or Very high. Provinces without a map stay blank.")}</p>
          </div>
          <div>
            <h3>{t("Rain watch: where heavy rain has fallen or is forecast")}</h3>
            <p>{t("Every 6 hours we read a global weather-model forecast (Open-Meteo) at every city and municipality, and take each town's wettest day from yesterday through the day after tomorrow: floods follow rain that has already fallen as well as rain to come. It is graded with PAGASA's 24-hour rainfall classes (50 mm heavy, 100 mm intense, 200 mm torrential) plus a lower 30 mm tier, because weather models smooth out local downpours. \"Fallen\" rain is still the model's estimate, not a gauge reading. Each run is archived so it can be scored against what happened.")}</p>
          </div>
        </div>
        {fb && (
          <>
            <h3 style={{ margin: "28px 0 6px", fontSize: 17, fontWeight: 600 }}>{t("Do those rain amounts line up with real floods?")}</h3>
            <p className="muted" style={{ maxWidth: "80ch", margin: 0 }}>
              {t("For {events} floods in the Dartmouth Flood Observatory archive (1985 to 2021) we took the rain that reanalysis (ERA5) places at the flood's location during the flood, and compared it with the same place and calendar days in four other years ({controls} comparison periods). Reanalysis averages rain over tens of kilometres, as the forecast models do.", { events: fb.events, controls: fb.controls })}
            </p>
            <div className="card" style={{ padding: 6, overflowX: "auto", marginTop: 14, maxWidth: 760 }}>
              <table className="data-table">
                <thead><tr><th>{t("Wettest day reached")}</th><th>{t("During recorded floods")}</th><th>{t("Same place and season, other years")}</th><th>{t("Times more often")}</th></tr></thead>
                <tbody>
                  {fb.thresholds.map((th) => (
                    <tr key={th.mm}><td>{t("{mm} mm or more", { mm: th.mm })}</td><td className="tabular">{Math.round(th.floods * 100)}%</td><td className="tabular">{Math.round(th.controls * 100)}%</td>
                      <td className="tabular">{th.controls > 0 ? `${(th.floods / th.controls).toFixed(1)}×` : t("n/a")}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="muted" style={{ maxWidth: "80ch", marginTop: 12 }}>
              {t("The typical wettest day was {flood} mm during floods against {control} mm otherwise.", { flood: fb.medianWettestDay.flood, control: fb.medianWettestDay.control })}
              {" "}{floodVerdict(fb)}
            </p>
          </>
        )}
      </section>

      <section className="page-section" id="air">
        <div className="section-head">
          <div>
            <div className="eyebrow">{t("Air")}</div>
            <h2>{t("Haze, fires and volcanic gas")}</h2>
            <p>{t("Three separate things share the air page, each from a different kind of source: a model, a satellite and the PHIVOLCS bulletins. None of them is a measurement at your door.")}</p>
          </div>
        </div>
        <div className="method-grid">
          <div>
            <h3>{t("Haze: a global model, read in 45 km squares")}</h3>
            <p>{t("Fine particles (PM2.5) come from the Copernicus Atmosphere Monitoring Service forecast, fetched twice a day through Open-Meteo for every model square near land, from yesterday to about four days ahead. Each day is reduced to its 24-hour average, the figure DENR's air quality bands are defined on, and its worst hour. We have not yet checked the model against ground sensors in the Philippines, so read it as a guide to regional haze. Air beside a busy road is usually worse than its square's average.")}</p>
          </div>
          <div>
            <h3>{t("Fires: heat seen by satellite")}</h3>
            <p>{t("NASA's FIRMS service lists every 375 m patch that the VIIRS instruments on the NOAA-20 and NOAA-21 satellites found hot enough to be a fire. We keep the last 7 days over land, drop low-confidence detections, and count heat within 6 km of an active volcano as volcanic. Small fires, short fires and fires under cloud are missed, and some factories and flares are counted.")}</p>
          </div>
          <div>
            <h3>{t("Volcanic gas: PHIVOLCS measurements and the wind")}</h3>
            <p>{t("The sulfur dioxide figure is PHIVOLCS's latest measurement from its bulletin. The wedge on the map covers the towns within 40 km in the direction a weather model's wind is blowing above the volcano, 45° to either side. It shows where gas is heading, not how much reaches the ground.")}</p>
          </div>
        </div>
        {ab && Object.keys(ab.drift).length > 0 && (
          <>
            <h3 style={{ margin: "28px 0 6px", fontSize: 17, fontWeight: 600 }}>{t("Does the wind say where the gas goes?")}</h3>
            <p className="muted" style={{ maxWidth: "80ch", margin: 0 }}>
              {t("PHIVOLCS bulletins record the direction each plume drifted. For every such day since mid-2022 we compared it with the model's daytime wind above the volcano at five heights, and kept the height that agreed best: near the ground for low Taal, higher up for tall cones. The wind has to beat a simple guess, that the plume always goes the way it most often does.")}
            </p>
            <div className="card" style={{ padding: 6, overflowX: "auto", marginTop: 14, maxWidth: 820 }}>
              <table className="data-table">
                <thead><tr><th>{t("Volcano")}</th><th>{t("Days compared")}</th><th>{t("Wind height used")}</th><th>{t("Wind within 45° of the drift")}</th><th>{t("Usual direction, every day")}</th></tr></thead>
                <tbody>
                  {Object.entries(ab.drift).map(([slug, r]) => (
                    <tr key={slug}><td>{r.name}</td><td className="tabular">{r.days.toLocaleString()}</td><td>{windHeight(r.best)}</td>
                      <td className="tabular">{Math.round(r.levels[r.best].within45 * 100)}%</td>
                      <td className="tabular">{Math.round(r.usualWithin45 * 100)}% <span className="faint">({COMPASS_NAME[r.usualDrift] ?? r.usualDrift})</span></td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
        {ab?.vogWeather && (
          <>
            <h3 style={{ margin: "28px 0 6px", fontSize: 17, fontWeight: 600 }}>{t("What goes with vog at Taal?")}</h3>
            <p className="muted" style={{ maxWidth: "80ch", margin: 0 }}>
              {t("PHIVOLCS noted vog in {vog} of {all} Taal bulletins. Almost all of those days ({share}) had gas output of 1,000 tonnes a day or more, but so did most days without vog. What set vog days apart was calm air: the wind averaged {windVog} km/h on vog days and {windOther} km/h on the rest.", {
                vog: ab.vogHistory.vogDays, all: ab.vogHistory.bulletins.toLocaleString(), share: `${Math.round(ab.vogHistory.above1000.shareOfVogDays * 100)}%`,
                windVog: ab.vogWeather.windOnVogDays.median, windOther: ab.vogWeather.windOnOtherDays.median })}
              {" "}{t("The page therefore flags a day when gas is at 1,000 tonnes or more and the day's wind averages 8 km/h or less. From {from} to {to}, that rule flagged {flagged} of days; vog was noted on {hit} of them, against {base} of all days, and it caught {caught} of the vog days. It is a statement about conditions, not a forecast that vog will form.", {
                from: fmtDate(ab.vogWeather.from), to: fmtDate(ab.vogWeather.to), flagged: `${Math.round(ab.vogWeather.rule.shareOfDays * 100)}%`, hit: `${Math.round(ab.vogWeather.rule.vogOnFlagged * 100)}%`,
                base: `${Math.round(ab.vogWeather.rule.vogOnAllDays * 100)}%`, caught: `${Math.round(ab.vogWeather.rule.vogDaysCaught * 100)}%` })}
            </p>
          </>
        )}
        {ab?.vog && (
          <>
            <h3 style={{ margin: "28px 0 6px", fontSize: 17, fontWeight: 600 }}>{t("Does the haze model see vog?")}</h3>
            <p className="muted" style={{ maxWidth: "80ch", margin: 0 }}>
              {t("Partly. On the {n} days with vog between {from} and {to}, the model's fine particles for Taal's square had a middle value of {vog} µg/m³, against {other} on other days, and {share} of vog days fell in the model's haziest quarter of days. The model is hazier on vog days, likely because the same still, humid air traps other pollution too, but it does not follow Taal's gas directly. The haze map is not a vog map.", {
                n: ab.vog.vogDays, from: fmtDate(ab.vog.from), to: fmtDate(ab.vog.to), vog: ab.vog.pm25.vogMedian, other: ab.vog.pm25.otherMedian, share: `${Math.round(ab.vog.pm25.vogAboveUpperQuarter * 100)}%` })}
            </p>
          </>
        )}
      </section>

      <section className="page-section" id="health">
        <div className="section-head">
          <div>
            <div className="eyebrow">{t("Health")}</div>
            <h2>{t("Hospitals and the hazards they face")}</h2>
            <p>{t("No public list gives both where every hospital is and what kind of hospital it is, so the health page joins two.")}</p>
          </div>
        </div>
        <div className="method-grid">
          <div>
            <h3>{t("Where: OpenStreetMap")}</h3>
            <p>{t("Positions of hospitals, infirmaries, health centres, barangay health stations, birthing homes and clinics come from OpenStreetMap, as exported monthly for the Philippines by the Humanitarian OpenStreetMap Team. Pharmacies, dentists and private doctors' offices are left out. A facility mapped twice, as a point and as a building, is kept once.")}</p>
          </div>
          <div>
            <h3>{t("What kind: PhilHealth's accredited list")}</h3>
            <p>{t("PhilHealth publishes every accredited hospital and infirmary with its level, beds and whether it is government or private, but without map positions. Each entry is matched to a mapped facility in the same town by its name, ignoring the town's own name and words such as 'hospital', so two hospitals that share only their town are not confused. An entry with no match is drawn at its town's centre and its hazards are not rated. The DOH's own facility registry would be the better source, but its site does not allow automated downloads.")}</p>
          </div>
          <div>
            <h3>{t("The hazard ratings")}</h3>
            <p>{t("Each mapped facility gets the ratings a clicked point gets in the area lookup, from the land within 1 km: flooding in a 100-year rain and, separately, in a 5-year rain, storm surge and landslide from the UP NOAH maps; whether it lies in a PHIVOLCS Permanent Danger Zone; and the distance to the nearest mapped active fault. Terrain steepness, which the area lookup adds in the browser, is not included.")}</p>
          </div>
        </div>
      </section>

      <section className="page-section">
        <div className="section-head"><div><div className="eyebrow">{t("Data")}</div><h2>{t("Sources")}</h2></div></div>
        <ul className="sources">
          {(man?.sources ?? []).map((s) => (
            <li key={s.name}><a href={s.url} target="_blank" rel="noreferrer">{s.name} ↗</a><span className="muted"> · {t(s.note)}</span></li>
          ))}
        </ul>
        {man && <p className="faint mono" style={{ fontSize: 12 }}>{t("Data generated {date} · bulletins {first} – {last}", { date: fmtDate(man.generatedAt), first: fmtDate(man.firstBulletinDate), last: fmtDate(man.latestBulletinDate) })}</p>}
      </section>
    </div>
  );
}

/** A plain reading of the threshold check, written from the numbers so it cannot drift from them. */
function floodVerdict(fb: FloodBacktest): string {
  const t50 = fb.thresholds.find((th) => th.mm === 50), t100 = fb.thresholds.find((th) => th.mm === 100);
  if (!t50 || !t100) return "";
  const lift = t50.controls > 0 ? t50.floods / t50.controls : Infinity;
  const p = (x: number) => `${Math.round(x * 100)}%`;
  if (lift < 1.5) {
    return t("In this check a 50 mm day was barely more common during floods than otherwise ({lift} times), so the rain classes are shown as context only.", { lift: lift.toFixed(1) });
  }
  return t("So heavy modelled rain is a real signal: a 50 mm day was {lift} times more common during floods. It is not a flood forecast, though. {below50} of recorded floods never reached 50 mm in the model (floods also follow days of lesser rain, rain upstream, and downpours too local for the model to see), only {reached100} reached 100 mm, and {ordinary50} of ordinary periods reached 50 mm with no major flood on record. That is why the page shows the rain and the flood-prone land side by side instead of a flood probability.", {
    lift: lift.toFixed(1), below50: p(1 - t50.floods), reached100: p(t100.floods), ordinary50: p(t50.controls),
  });
}

/** The backtest's training summary. The report words it as "6,712 volcano-days of bulletins (Apr 2021 – Nov 2026),
    5 volcanoes"; when it has that shape the whole sentence is one phrase, otherwise the report's text is shown as issued. */
function trainedOn(text: string): React.ReactNode {
  const oos = { oos: (c: React.ReactNode) => <G k="out-of-sample">{c}</G> };
  const p = /^([\d,]+) volcano-days of bulletins \((.+)\), (\d+) volcanoes$/.exec(text);
  return p
    ? tx("Trained on {days} volcano-days of bulletins ({period}), {n} volcanoes. All figures are <oos>out-of-sample</oos>.", { days: p[1], period: p[2], n: p[3] }, oos)
    : tx("Trained on {trainedOn}. All figures are <oos>out-of-sample</oos>.", { trainedOn: text }, oos);
}

/** Metric values the report gives as text ("27 of 29", "30 days", "n/a"): the words around the numbers are translated. */
function metricText(v: string): string {
  const share = /^(\d+) of (\d+)$/.exec(v), days = /^(\d+) days$/.exec(v);
  if (share) return t("{a} of {b}", { a: share[1], b: share[2] });
  if (days) return t("{n} days", { n: days[1] });
  return v === "n/a" ? t("n/a") : v;
}

function XYChart({ points, xLabel, yLabel, label, kind }: { points: { x: number; y: number; n?: number }[]; xLabel: string; yLabel: string; label: string; kind: "line" | "dots" }) {
  const [ref, { width }] = useSize<HTMLDivElement>();
  const h = 260;
  const ml = 44, mb = 34, mt = 8, mr = 10;
  const maxV = kind === "dots" ? Math.max(0.05, ...points.map((p) => Math.max(p.x, p.y))) * 1.1 : 1;
  const x = scaleLinear().domain([0, maxV]).range([ml, Math.max(width - mr, ml + 10)]);
  const y = scaleLinear().domain([0, maxV]).range([h - mb, mt]);
  const d = line<{ x: number; y: number }>().x((p) => x(p.x)).y((p) => y(p.y))(points) ?? "";
  return (
    <div ref={ref}>
      {width > 0 && (
        <svg width={width} height={h} role="img" aria-label={label}>
          {x.ticks(4).map((tick) => (
            <g key={`x${tick}`}>
              <line x1={x(tick)} x2={x(tick)} y1={mt} y2={h - mb} stroke="var(--grid)" />
              <text x={x(tick)} y={h - mb + 16} textAnchor="middle" className="axis-text">{Math.round(tick * 100)}%</text>
            </g>
          ))}
          {y.ticks(4).map((tick) => (
            <g key={`y${tick}`}>
              <line x1={ml} x2={x(maxV)} y1={y(tick)} y2={y(tick)} stroke="var(--grid)" />
              <text x={ml - 8} y={y(tick)} dy="0.32em" textAnchor="end" className="axis-text">{Math.round(tick * 100)}%</text>
            </g>
          ))}
          <line x1={x(0)} y1={y(0)} x2={x(maxV)} y2={y(maxV)} stroke="var(--axis)" />
          {kind === "line" ? (
            <path d={d} fill="none" stroke="var(--series-4)" strokeWidth={2} strokeLinejoin="round" />
          ) : (
            points.map((p, i) => <circle key={i} cx={x(p.x)} cy={y(p.y)} r={Math.max(4, Math.min(10, Math.sqrt(p.n ?? 1) / 6))} fill="var(--series-4)" stroke="var(--surface-1)" strokeWidth={2}
              data-tip-head={t("Predicted {pct}%", { pct: (p.x * 100).toFixed(1) })} data-tip={t("An eruption began within 30 days after {pct}% of these {n} volcano-days. Perfect calibration sits on the diagonal.", { pct: (p.y * 100).toFixed(1), n: p.n?.toLocaleString() ?? "" })} />)
          )}
          <text x={x(maxV)} y={h - 4} textAnchor="end" className="axis-text">{xLabel}</text>
          <text x={ml} y={mt + 2} className="axis-text" dy="0.8em" dx="6">{yLabel}</text>
        </svg>
      )}
    </div>
  );
}

function ExpTable({ title, rows, omit = [] }: { title: string; rows: Record<string, Record<string, number | string | null>>; omit?: string[] }) {
  const names = Object.keys(rows);
  if (!names.length) return null;
  const cols = Object.keys(rows[names[0]]).filter((c) => !omit.includes(c));
  return (
    <div className="card" style={{ padding: 18, marginBottom: 16, overflowX: "auto" }}>
      <div className="eyebrow" style={{ marginBottom: 10 }}>{title}</div>
      <table className="data-table">
        <thead><tr><th></th>{cols.map((c) => <th key={c}><G k={c} /></th>)}</tr></thead>
        <tbody>
          {names.map((n) => (
            <tr key={n}>
              <td><G k={n}>{t(n.replace(/-/g, " ").replace(/^./, (x) => x.toUpperCase()))}</G></td>
              {cols.map((c) => {
                const v = rows[n][c];
                return <td key={c} className="tabular">{v == null ? t("n/a") : typeof v === "number" ? (Number.isInteger(v) ? v.toLocaleString() : v.toFixed(3)) : v}</td>;
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** A glossary term when one exists for `k`, otherwise plain text. `k` is the report's own label (a lookup key, never
    translated); shown on its own it is translated here, and falls back to the label as written. */
function G({ k, children, inLink }: { k: string; children?: React.ReactNode; inLink?: boolean }) {
  const g = GLOSSARY[k];
  const label = children ?? t(k);
  return g ? <Term tip={g.tip} head={g.head} inLink={inLink}>{label}</Term> : <>{label}</>;
}
