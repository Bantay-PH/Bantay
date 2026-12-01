import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { AlertChip, Sparkline } from "../components/bits";
import { EruptionTimeline } from "../components/EruptionTimeline";
import { RiskPanel } from "../components/RiskPanel";
import { TimeSeriesStrip } from "../components/charts/TimeSeriesStrip";
import type { VolcanoDetail, VolcanoSummary } from "../lib/data";
import { ALERT_LABELS, bandColor, loadVolcano, loadVolcanoes } from "../lib/data";
import { fmtDate, fmtNum, relDays } from "../lib/format";
import { useFocusMemory } from "../lib/navMemory";
import { IS_PHONE, IS_TOUCH } from "../lib/device";
import { Hud } from "../components/Hud";
import { VolcanoScene, rockfallsPerDay } from "../three/VolcanoScene";
import PAGES from "../lib/pages.json";

export function VolcanoPage() {
  const { slug = "" } = useParams();
  const [all, setAll] = useState<VolcanoSummary[]>([]);
  const [detail, setDetail] = useState<VolcanoDetail | null>(null);
  const [xray, setXray] = useState(false);
  const [moreGeo, setMoreGeo] = useState(false);
  const navigate = useNavigate();
  const v = all.find((x) => x.slug === slug);
  // phones show the start of a long geology summary, with the rest a tap away
  const longGeo = IS_PHONE && (detail?.summary?.length ?? 0) > 280;

  useEffect(() => {
    loadVolcanoes().then(setAll);
  }, []);
  useEffect(() => {
    setDetail(null);
    setXray(false);
    setMoreGeo(false);
    window.scrollTo(0, 0);
    loadVolcano(slug).then(setDetail).catch(() => setDetail(null));
  }, [slug]);
  useEffect(() => {
    if (v) document.title = (v.monitored ? PAGES.volcano.title : PAGES.volcano.titleOther).replace("{name}", v.name);
  }, [v]);
  useFocusMemory("volcano", slug);

  if (!v) return <div className="page-loading" />;
  const nQuakes = detail?.quakes.length ?? 0;
  const monitored = all.filter((x) => x.monitored).sort((a, b) => b.risk.score - a.risk.score);
  const others = all.filter((x) => !x.monitored).sort((a, b) => a.name.localeCompare(b.name));

  return (
    <div className="vpage">
      <section className="vhero">
        <div className="vhero-canvas"><VolcanoScene volcano={v} detail={detail} xray={xray} /></div>
        <div className="vhero-shade" />
        <Hud label={`${v.name.toUpperCase()} · ${v.lat.toFixed(3)}°N ${v.lon.toFixed(3)}°E`} />
        <div className="vhero-top">
          <Link to="/" className="btn back">← All volcanoes</Link>
          <label className="vpick">
            <span className="sr-only">Go to volcano</span>
            <select value={slug} onChange={(e) => navigate(`/volcano/${e.target.value}`)}>
              <optgroup label="Monitored daily by PHIVOLCS">
                {monitored.map((x) => <option key={x.slug} value={x.slug}>{x.name}{x.alert ? ` · Alert ${x.alert.level}` : ""}</option>)}
              </optgroup>
              <optgroup label="Other active volcanoes">
                {others.map((x) => <option key={x.slug} value={x.slug}>{x.name}</option>)}
              </optgroup>
            </select>
          </label>
        </div>
        <div className="vhero-title fade-in">
          <div className="eyebrow">{v.province} · {v.region}</div>
          <h1>{v.name}</h1>
          <div className="vhero-sub">
            <span>{v.type}</span>
            <span className="sep" />
            <span className="tabular">{v.elevation.toLocaleString()} m</span>
            <span className="sep" />
            <span>{v.lastEruption?.ongoing ? "Erupting now" : v.lastEruption?.year ? `Last eruption ${v.lastEruption.year}` : "No recorded historical eruption"}</span>
          </div>
        </div>
        <div className="vhero-card glass fade-in">
          {v.alert ? (
            <>
              <div className="eyebrow">PHIVOLCS alert level</div>
              <div className="al-row">
                <span className="al-num" style={{ color: v.alert.level > 0 ? "var(--ember-5)" : "var(--ink-1)" }}>{v.alert.level}</span>
                <div>
                  <div className="al-label">{ALERT_LABELS[v.alert.level]}</div>
                  <div className="faint mono" style={{ fontSize: 11 }}>as of {fmtDate(v.alert.date)}</div>
                </div>
              </div>
              <div className="divider" />
            </>
          ) : null}
          <div className="eyebrow">Eruption risk index</div>
          <div className="al-row">
            <span className="al-num" style={{ color: bandColor(v.risk.bandIndex) }}>{Math.round(v.risk.score)}</span>
            <div>
              <div className="al-label">{v.risk.band}</div>
              {v.monitored && <Sparkline values={v.spark} width={120} height={26} />}
            </div>
          </div>
        </div>
        <div className="vhero-cta fade-in">
          <button className="btn cta" onClick={() => document.getElementById("vdata")?.scrollIntoView({ behavior: "smooth" })}>
            Explore {v.name}'s data <span aria-hidden>↓</span>
          </button>
        </div>
        <div className="vhero-tools">
          {nQuakes > 0 && (
            <button className={`btn ${xray ? "on" : ""}`} onClick={() => setXray((x) => !x)}>
              {xray ? "Show surface" : `X-ray · ${nQuakes} located earthquakes`}
            </button>
          )}
        </div>
        <div className="scroll-cue mono">Scroll</div>
      </section>

      <div id="vdata" />
      {v.monitored && v.latest && (
        <section className="page-section" id="now">
          <div className="section-head">
            <div>
              <div className="eyebrow">Right now</div>
              <h2>Latest observations</h2>
              <p>From the PHIVOLCS 24-hour bulletin of {fmtDate(v.latest.date)} ({relDays(v.latest.date)}).</p>
            </div>
          </div>
          <div className="grid-tiles">
            <Tile className="tile-alert" label="Alert level" value={v.alert ? `${v.alert.level}` : "n/a"} sub={v.alert ? ALERT_LABELS[v.alert.level] : ""} chip={<AlertChip level={v.alert?.level} compact />} />
            <Tile label="Volcanic earthquakes" value={fmtNum(v.latest.veq)} sub={quakeNote(v.latest.seismicityText)} />
            <Tile label="Sulfur dioxide flux" value={v.latest.so2 != null ? `${fmtNum(v.latest.so2)}` : "n/a"} unit="t/day" sub={v.latest.so2Date ? `measured ${fmtDate(v.latest.so2Date)}` : ""} />
            <Tile label="Plume" value={v.latest.plumeHeight != null ? fmtNum(v.latest.plumeHeight) : "n/a"} unit={v.latest.plumeHeight != null ? "m" : ""} sub={v.latest.plumeText ?? ""} />
            <Tile label="Ground deformation" value="" sub={v.latest.deformation ?? "n/a"} wide />
            {v.latest.glow && <Tile label="Crater glow" value="" sub={v.latest.glow} />}
            {rockfallsPerDay(detail) != null && <Tile label="Rockfall events" value={fmtNum(rockfallsPerDay(detail))} sub="past 24 hours" />}
            {v.latest.lakeTemp != null && <Tile label="Crater lake temperature" value={fmtNum(v.latest.lakeTemp, 1)} unit="°C" sub={v.latest.lakePh != null ? `pH ${v.latest.lakePh}` : ""} />}
          </div>
        </section>
      )}

      <section className="page-section" id="risk">
        <div className="section-head">
          <div>
            <div className="eyebrow">Outlook</div>
            <h2>How likely is an eruption?</h2>
            <p className="long">
              The index combines this volcano's long-term eruption frequency with today's monitoring signals, each measured against
              the volcano's own recent baseline. It was tuned and tested against every eruption PHIVOLCS recorded since bulletins went digital.
            </p>
          </div>
        </div>
        <RiskPanel risk={v.risk} monitored={v.monitored} volcano={v} />
      </section>

      {detail?.series && (
        <section className="page-section" id="record">
          <div className="section-head">
            <div>
              <div className="eyebrow">Monitoring record</div>
              <h2>Every daily bulletin, on one timeline</h2>
              <p>{IS_TOUCH ? "Tap or drag across the chart" : "Hover"} to read any day. Eruption onsets from the PHIVOLCS eruption catalog are marked in every row.</p>
            </div>
          </div>
          <div className="card ts-card">
            <TimeSeriesStrip series={detail.series} eruptions={detail.events} />
          </div>
        </section>
      )}

      <section className="page-section" id="history">
        <div className="section-head">
          <div>
            <div className="eyebrow">History</div>
            <h2>Eruption record</h2>
            <p>From the PHIVOLCS eruption-history catalog and the Smithsonian Global Volcanism Program.</p>
          </div>
        </div>
        {detail ? <EruptionTimeline eruptions={detail.eruptions} /> : null}
      </section>

      {detail?.summary && (
        <section className="page-section about" id="about">
          <div className="section-head">
            <div>
              <div className="eyebrow">About</div>
              <h2>Geology</h2>
            </div>
          </div>
          <div className="about-grid">
            <div>
              <p className={`summary ${longGeo && !moreGeo ? "clamp" : ""}`}>{detail.summary}</p>
              {longGeo && !moreGeo && <button className="more-link" onClick={() => setMoreGeo(true)}>Read more</button>}
            </div>
            <dl className="facts">
              {detail.landform && (<div><dt>Landform</dt><dd>{detail.landform}</dd></div>)}
              {detail.rockType && (<div><dt>Dominant rock</dt><dd>{detail.rockType}</dd></div>)}
              {detail.tectonic && (<div><dt>Tectonic setting</dt><dd>{detail.tectonic}</dd></div>)}
              <div><dt>Coordinates</dt><dd className="mono">{v.lat.toFixed(3)}°N, {v.lon.toFixed(3)}°E</dd></div>
              {v.pdzKm && (<div><dt>Permanent Danger Zone</dt><dd>{v.pdzKm} km radius</dd></div>)}
            </dl>
          </div>
          <p className="faint" style={{ fontSize: 12, marginTop: 20 }}>Geological summary: Global Volcanism Program, Smithsonian Institution.</p>
        </section>
      )}
    </div>
  );
}

/** The bulletin's seismicity line, unless it only repeats the count ("7 volcanic earthquakes"). */
function quakeNote(text?: string | null) {
  return text && !/^\d+ volcanic earthquakes?$/i.test(text.trim()) ? text : "past 24 hours";
}

function Tile({ label, value, unit, sub, chip, wide, className = "" }: { label: string; value: string; unit?: string; sub?: string; chip?: React.ReactNode; wide?: boolean; className?: string }) {
  return (
    <div className={`card tile ${wide ? "wide" : ""} ${className}`}>
      <div className="label">{label}</div>
      {value && (
        <div className="value">
          {value}
          {unit && <span className="unit"> {unit}</span>}
        </div>
      )}
      {chip && !value ? chip : null}
      {sub && <div className={value ? "sub" : "sub big"}>{sub}</div>}
    </div>
  );
}
