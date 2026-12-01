import { scaleLinear } from "d3-scale";
import { line } from "d3-shape";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import type { Manifest, ModelReport, QuakeSummary } from "../lib/data";
import { loadManifest, loadModel, loadQuakeSummary } from "../lib/data";
import type { FloodBacktest, TyphoonSummary } from "../lib/hazards";
import { loadFloodBacktest, loadTyphoonSummary } from "../lib/hazards";
import { Term } from "../components/bits";
import { GLOSSARY } from "../lib/glossary";
import { fmtDate } from "../lib/format";
import { useSize } from "../lib/useSize";
import { IS_PHONE } from "../lib/device";
import PAGES from "../lib/pages.json";

/* Ten headline metrics fill two even rows; this one repeats what "Onsets flagged" and the High-band cards already show. */
const HIDDEN_METRICS = new Set(["Onsets preceded by a High score (30 days)"]);
const PHONE_ONSETS = 10;

export function Methodology() {
  const [m, setM] = useState<ModelReport | null>(null);
  const [man, setMan] = useState<Manifest | null>(null);
  const [qs, setQs] = useState<QuakeSummary | null>(null);
  const [ts, setTs] = useState<TyphoonSummary | null>(null);
  const [fb, setFb] = useState<FloodBacktest | null>(null);
  const [allOnsets, setAllOnsets] = useState(!IS_PHONE); // phones start with the most recent
  useEffect(() => {
    loadModel().then(setM).catch(() => null);
    loadManifest().then(setMan).catch(() => null);
    loadQuakeSummary().then(setQs).catch(() => null);
    loadTyphoonSummary().then(setTs).catch(() => null);
    loadFloodBacktest().then(setFb).catch(() => null);
    document.title = PAGES.methodology.title;
    window.scrollTo(0, 0);
  }, []);

  return (
    <div className="method">
      <section className="page-section" style={{ paddingTop: 120 }}>
        <div className="eyebrow">Methodology</div>
        <h1 className="method-title">How each hazard is measured, and how well it holds up</h1>
        <p className="lede wide">
          Every figure on this site comes from public data. Every forecast was tested against history it had not seen,
          and where a model failed that test we publish the record instead of a probability. These are independent estimates,
          not official forecasts. <b>PHIVOLCS (volcanoes, earthquakes) and PAGASA (typhoons, floods) are the authoritative
          sources for decisions about safety.</b>
        </p>
        <div className="method-hz">
          <a href="#volcano" className="card">
            <div className="eyebrow">Volcanoes</div>
            <b>30-day eruption probability</b>
            <p>Bulletin signals against each volcano's own baseline; two models averaged.</p>
            <span className="mono">{m ? <>Held-out <G inLink k="ROC AUC" /> {Number(m.metrics["ROC AUC"]).toFixed(2)}</> : "Backtested"} · details below ↓</span>
          </a>
          <Link to="/earthquakes" className="card">
            <div className="eyebrow">Earthquakes</div>
            <b>Aftershock outlooks and shaking estimates</b>
            <p><G inLink k="Reasenberg–Jones" /> model fitted to Philippine sequences. Shaking zones from <G inLink k="Atkinson & Wald (2007)" /> with
              a <G inLink k="finite-rupture distance" />. A city probability model failed its <G inLink k="forward test" />, so it is not published.</p>
            <span className="mono">{qs ? `Backtested on ${qs.aftershock.backtest.sequences} M6+ sequences` : "Backtested"} →</span>
          </Link>
          <Link to="/typhoons" className="card">
            <div className="eyebrow">Typhoons</div>
            <b>Exposure from {ts ? (() => { const [a, b] = ts.years.split("–").map(Number); return `${b - a + 1} seasons`; })() : "decades"} of tracks</b>
            <p>Typhoons passing within {ts?.radiusKm ?? 100} km of each place, per decade, from <G inLink k="IBTrACS" /> best tracks.</p>
            <span className="mono">{ts ? <>Rates from {ts.backtest.train} ranked {ts.backtest.test} exposure at <G inLink k="ρ" /> = {ts.backtest.spearman.toFixed(2)}</> : "Backtested"} →</span>
          </Link>
          <a href="#floods" className="card">
            <div className="eyebrow">Floods</div>
            <b>Hazard maps plus a rain watch</b>
            <p>Flood-prone land from <G inLink k="UP NOAH">UP NOAH hazard maps</G>, and rain fallen or forecast, read against PAGASA's rainfall classes.
              A watch on rain, not a forecast of floods.</p>
            <span className="mono">{fb ? `Thresholds checked on ${fb.events} recorded floods` : "Checked on recorded floods"} · details below ↓</span>
          </a>
          <Link to="/place" className="card">
            <div className="eyebrow">Area lookup</div>
            <b>Five indicator levels for any place</b>
            <p>Flood, storm-surge and landslide zones from <G inLink k="UP NOAH">UP NOAH hazard maps</G>, judged across a whole city or municipality
              (or within 1 km of a clicked point), plus catalogs of past floods, slides, storms and quakes. <G inLink k="Fixed thresholds" />,
              not probabilities.</p>
            <span className="mono">Search a town →</span>
          </Link>
        </div>
      </section>

      <section className="page-section" id="volcano" style={{ paddingBottom: 0 }}>
        <div className="eyebrow">Volcanoes</div>
        <h2 style={{ margin: "6px 0 8px" }}>The volcano risk index</h2>
        <p className="lede wide">
          The index estimates the chance that a new eruption begins within the next {m?.horizonDays ?? 30} days.
        </p>
      </section>

      <section className="page-section">
        <div className="method-grid">
          <div>
            <h3>1 · Long-term background</h3>
            <p>
              Each volcano starts from its own eruption frequency over recent centuries, using the PHIVOLCS eruption-history
              catalog and the Smithsonian Global Volcanism Program. A volcano that erupts every few years starts higher than
              one quiet for centuries. For the {man ? 24 - 5 : 19} volcanoes without daily bulletins, this is the whole index.
            </p>
          </div>
          <div>
            <h3>2 · Today's signals, against the volcano's own normal</h3>
            <p>
              For Mayon, Taal, Kanlaon, Bulusan and Pinatubo, each daily bulletin is parsed into numbers: volcanic earthquake
              counts, tremor, rockfalls, sulfur dioxide flux, plume height, ground deformation and the alert level. Each signal is
              compared with that volcano's <G k="baseline">trailing 6-month baseline</G>, so 50 earthquakes means something different at Taal than at Mayon.
            </p>
          </div>
          <div>
            <h3>3 · Two models, averaged</h3>
            <p>
              A <G k="regularised logistic regression" /> with a baseline for each volcano, and <G k="gradient-boosted decision trees" /> that
              can capture interactions between signals. Their average beat either alone on every <G k="out-of-sample" /> measure. Each volcano
              page shows which signals are moving its index: how much the <G k="odds" /> would change if that signal returned to normal.
              The probability is mapped to a 0–100 score and five <G k="bands" />.
            </p>
          </div>
          <div>
            <h3>4 · Tested on eruptions it never saw</h3>
            <p>
              The model is evaluated by <G k="leave-one-out">leaving out one eruption sequence at a time</G>: it is fitted on everything
              else, then scored on the held-out period day by day, using only information published before each day. Results below.
            </p>
          </div>
        </div>
      </section>

      {m && (
        <>
          <section className="page-section">
            <div className="section-head">
              <div>
                <div className="eyebrow">Backtest</div>
                <h2>Held-out performance</h2>
                <p>Trained on {m.trainedOn}. All figures are <G k="out-of-sample" />.</p>
              </div>
            </div>
            <div className="grid-tiles metric-tiles">
              {Object.entries(m.metrics).filter(([k]) => !HIDDEN_METRICS.has(k)).map(([k, v]) => (
                <div className="card tile" key={k}>
                  <div className="label"><G k={k} /></div>
                  <div className="value">{typeof v === "number" ? (Math.abs(v) < 1 && v !== 0 ? v.toFixed(2) : v.toLocaleString()) : v}</div>
                </div>
              ))}
            </div>
            {Object.keys(m.baselines).length > 0 && (
              <div className="card" style={{ marginTop: 16, padding: 18, overflowX: "auto" }}>
                <div className="eyebrow" style={{ marginBottom: 10 }}>Compared with simpler approaches</div>
                <table className="data-table">
                  <thead>
                    <tr><th>Approach</th>{Object.keys(Object.values(m.baselines)[0]).map((c) => <th key={c}><G k={c} /></th>)}</tr>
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
                <div className="eyebrow"><G k="ROC curve" /></div>
                <p className="muted" style={{ fontSize: 13, margin: "6px 0 10px" }}>Share of pre-eruption days flagged vs. share of quiet days flagged, across all thresholds.</p>
                <XYChart points={m.roc.map((p) => ({ x: p.fpr, y: p.tpr }))} xLabel="False alarm rate" yLabel="Detection rate" kind="line" />
              </div>
              <div className="card" style={{ padding: 18 }}>
                <div className="eyebrow"><G k="Calibration" /></div>
                <p className="muted" style={{ fontSize: 13, margin: "6px 0 10px" }}>When the model says X%, how often did an eruption follow? Points on the diagonal are well calibrated.</p>
                <XYChart points={m.calibration.map((c) => ({ x: c.predicted, y: c.observed, n: c.n }))} xLabel="Predicted probability" yLabel="Observed frequency" kind="dots" />
              </div>
            </div>
          </section>

          <section className="page-section">
            <div className="section-head">
              <div>
                <div className="eyebrow">Event by event</div>
                <h2>Every eruption onset in the test period</h2>
                <p><G k="Lead time" /> is how many days before onset the index first entered the Elevated band (score ≥ 40) and stayed there.</p>
              </div>
            </div>
            <div className="card" style={{ padding: 6, overflowX: "auto" }}>
              <table className="data-table events">
                <thead>
                  <tr><th>Volcano</th><th>Onset</th><th>Type</th><th><G k="Peak score in prior 30 days" /></th><th><G k="Alert level the day before" /></th><th><G k="Lead time" /></th><th><G k="Flagged" /></th></tr>
                </thead>
                <tbody>
                  {(allOnsets ? m.events : m.events.slice(-PHONE_ONSETS)).map((e, i) => (
                    <tr key={i}>
                      <td>{e.volcano}</td>
                      <td className="mono">{fmtDate(e.date)}</td>
                      <td>{e.kind}</td>
                      <td className="tabular">{e.maxScoreBefore != null ? Math.round(e.maxScoreBefore) : "n/a"}</td>
                      <td className="tabular">{e.alertBefore ?? "n/a"}</td>
                      <td className="tabular">{e.leadDays != null ? `${e.leadDays} days` : "n/a"}</td>
                      <td>{e.detected ? "Yes" : "No"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!allOnsets && m.events.length > PHONE_ONSETS && (
              <button className="btn more-list" style={{ marginTop: 10 }} onClick={() => setAllOnsets(true)}>
                Show all {m.events.length} onsets
              </button>
            )}
          </section>

          {m.experiments && (
            <section className="page-section">
              <div className="section-head">
                <div>
                  <div className="eyebrow">Model selection</div>
                  <h2>What was tried, and what earned its place</h2>
                  <p>Every alternative is scored the same way: <G k="out-of-sample" />, <G k="leave-one-out">one volcano-year held out at a time</G>.</p>
                </div>
              </div>
              <ExpTable title="Which signals add skill?" rows={m.experiments.featureSets} omit={["C"]} />
              <ExpTable title="Model family" rows={m.experiments.modelFamilies} />
              <ExpTable title="Forecast horizon" rows={m.experiments.horizons} />
              <ExpTable title="By volcano (full model)" rows={m.experiments.perVolcano} />
            </section>
          )}

          <section className="page-section">
            <div className="section-head"><div><div className="eyebrow">Signals</div><h2>Logistic component terms</h2>
              <p>The linear half of the model, shown for transparency. The tree half has no simple coefficients.</p></div></div>
            <div className="card" style={{ padding: 6, overflowX: "auto" }}>
              <table className="data-table">
                <thead><tr><th>Signal</th><th><G k="Effect on odds (per unit)" /></th><th>What it measures</th></tr></thead>
                <tbody>
                  {m.features.filter((f) => !f.key.startsWith("vol_")).map((f) => (
                    <tr key={f.key}><td>{f.label}</td><td className="tabular">{f.coef >= 0 ? "+" : "−"}{Math.abs(f.coef).toFixed(2)} ({Math.exp(f.coef).toFixed(2)}×)</td><td className="muted">{f.description}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="page-section">
            <div className="section-head"><div><div className="eyebrow">Limitations</div><h2>What to keep in mind</h2></div></div>
            <ul className="notes">{m.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>
          </section>
        </>
      )}

      <section className="page-section" id="floods">
        <div className="section-head">
          <div>
            <div className="eyebrow">Floods</div>
            <h2>Flood maps and the rain watch</h2>
            <p>
              Two different things are shown, and they answer different questions. The hazard maps say where water can reach. The
              rain watch says where heavy rain is forecast. Neither is a flood forecast.
            </p>
          </div>
        </div>
        <div className="method-grid">
          <div>
            <h3>Hazard maps: where water can reach</h3>
            <p>
              The UP NOAH maps simulate floods from a 5-year and a 100-year rain, and a storm surge above 4 m, over detailed terrain.
              For each city and municipality we measure the share of land flooded to medium depth or worse. A town counts as
              flood-prone when its rating on the area lookup's scale is High or Very high. Provinces without a map stay blank.
            </p>
          </div>
          <div>
            <h3>Rain watch: where heavy rain has fallen or is forecast</h3>
            <p>
              Every 6 hours we read a global weather-model forecast (Open-Meteo) at every city and municipality, and take each
              town's wettest day from yesterday through the day after tomorrow: floods follow rain that has already fallen as well
              as rain to come. It is graded with PAGASA's 24-hour rainfall classes (50 mm heavy, 100 mm intense, 200 mm torrential)
              plus a lower 30 mm tier, because weather models smooth out local downpours. "Fallen" rain is still the model's
              estimate, not a gauge reading. Each run is archived so it can be scored against what happened.
            </p>
          </div>
        </div>
        {fb && (
          <>
            <h3 style={{ margin: "28px 0 6px", fontSize: 17, fontWeight: 600 }}>Do those rain amounts line up with real floods?</h3>
            <p className="muted" style={{ maxWidth: "80ch", margin: 0 }}>
              For {fb.events} floods in the Dartmouth Flood Observatory archive (1985 to 2021) we took the rain that reanalysis (ERA5)
              places at the flood's location during the flood, and compared it with the same place and calendar days in four other
              years ({fb.controls} comparison periods). Reanalysis averages rain over tens of kilometres, as the forecast models do.
            </p>
            <div className="card" style={{ padding: 6, overflowX: "auto", marginTop: 14, maxWidth: 760 }}>
              <table className="data-table">
                <thead><tr><th>Wettest day reached</th><th>During recorded floods</th><th>Same place and season, other years</th><th>Times more often</th></tr></thead>
                <tbody>
                  {fb.thresholds.map((t) => (
                    <tr key={t.mm}><td>{t.mm} mm or more</td><td className="tabular">{Math.round(t.floods * 100)}%</td><td className="tabular">{Math.round(t.controls * 100)}%</td>
                      <td className="tabular">{t.controls > 0 ? `${(t.floods / t.controls).toFixed(1)}×` : "n/a"}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="muted" style={{ maxWidth: "80ch", marginTop: 12 }}>
              The typical wettest day was {fb.medianWettestDay.flood} mm during floods against {fb.medianWettestDay.control} mm otherwise.
              {" "}{floodVerdict(fb)}
            </p>
          </>
        )}
      </section>

      <section className="page-section">
        <div className="section-head"><div><div className="eyebrow">Data</div><h2>Sources</h2></div></div>
        <ul className="sources">
          {(man?.sources ?? []).map((s) => (
            <li key={s.name}><a href={s.url} target="_blank" rel="noreferrer">{s.name} ↗</a><span className="muted"> · {s.note}</span></li>
          ))}
        </ul>
        {man && <p className="faint mono" style={{ fontSize: 12 }}>Data generated {fmtDate(man.generatedAt)} · bulletins {fmtDate(man.firstBulletinDate)} – {fmtDate(man.latestBulletinDate)}</p>}
      </section>
    </div>
  );
}

/** A plain reading of the threshold check, written from the numbers so it cannot drift from them. */
function floodVerdict(fb: FloodBacktest): string {
  const t50 = fb.thresholds.find((t) => t.mm === 50), t100 = fb.thresholds.find((t) => t.mm === 100);
  if (!t50 || !t100) return "";
  const lift = t50.controls > 0 ? t50.floods / t50.controls : Infinity;
  const p = (x: number) => `${Math.round(x * 100)}%`;
  if (lift < 1.5) {
    return `In this check a 50 mm day was barely more common during floods than otherwise (${lift.toFixed(1)} times), so the rain classes are shown as context only.`;
  }
  return `So heavy modelled rain is a real signal: a 50 mm day was ${lift.toFixed(1)} times more common during floods. It is not a flood forecast, though. `
    + `${p(1 - t50.floods)} of recorded floods never reached 50 mm in the model (floods also follow days of lesser rain, rain upstream, and downpours `
    + `too local for the model to see), only ${p(t100.floods)} reached 100 mm, and ${p(t50.controls)} of ordinary periods reached 50 mm with no major flood on record. `
    + `That is why the page shows the rain and the flood-prone land side by side instead of a flood probability.`;
}

function XYChart({ points, xLabel, yLabel, kind }: { points: { x: number; y: number; n?: number }[]; xLabel: string; yLabel: string; kind: "line" | "dots" }) {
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
        <svg width={width} height={h} role="img" aria-label={`${yLabel} against ${xLabel}`}>
          {x.ticks(4).map((t) => (
            <g key={`x${t}`}>
              <line x1={x(t)} x2={x(t)} y1={mt} y2={h - mb} stroke="var(--grid)" />
              <text x={x(t)} y={h - mb + 16} textAnchor="middle" className="axis-text">{Math.round(t * 100)}%</text>
            </g>
          ))}
          {y.ticks(4).map((t) => (
            <g key={`y${t}`}>
              <line x1={ml} x2={x(maxV)} y1={y(t)} y2={y(t)} stroke="var(--grid)" />
              <text x={ml - 8} y={y(t)} dy="0.32em" textAnchor="end" className="axis-text">{Math.round(t * 100)}%</text>
            </g>
          ))}
          <line x1={x(0)} y1={y(0)} x2={x(maxV)} y2={y(maxV)} stroke="var(--axis)" />
          {kind === "line" ? (
            <path d={d} fill="none" stroke="var(--series-4)" strokeWidth={2} strokeLinejoin="round" />
          ) : (
            points.map((p, i) => <circle key={i} cx={x(p.x)} cy={y(p.y)} r={Math.max(4, Math.min(10, Math.sqrt(p.n ?? 1) / 6))} fill="var(--series-4)" stroke="var(--surface-1)" strokeWidth={2}
              data-tip-head={`Predicted ${(p.x * 100).toFixed(1)}%`} data-tip={`An eruption began within 30 days after ${(p.y * 100).toFixed(1)}% of these ${p.n?.toLocaleString() ?? ""} volcano-days. Perfect calibration sits on the diagonal.`} />)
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
              <td><G k={n}>{n.replace(/-/g, " ").replace(/^./, (x) => x.toUpperCase())}</G></td>
              {cols.map((c) => {
                const v = rows[n][c];
                return <td key={c} className="tabular">{v == null ? "n/a" : typeof v === "number" ? (Number.isInteger(v) ? v.toLocaleString() : v.toFixed(3)) : v}</td>;
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** A glossary term when one exists for `k`, otherwise plain text. */
function G({ k, children, inLink }: { k: string; children?: React.ReactNode; inLink?: boolean }) {
  const g = GLOSSARY[k];
  const label = children ?? k;
  return g ? <Term tip={g.tip} head={g.head} inLink={inLink}>{label}</Term> : <>{label}</>;
}
