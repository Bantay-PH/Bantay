import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { AlertChip, Sparkline } from "../components/bits";
import { EruptionTimeline } from "../components/EruptionTimeline";
import { RiskPanel } from "../components/RiskPanel";
import { TimeSeriesStrip } from "../components/charts/TimeSeriesStrip";
import type { VolcanoDetail, VolcanoSummary } from "../lib/data";
import { ALERT_LABELS, bandColor, isErupting, loadVolcano, loadVolcanoes, riskWord } from "../lib/data";
import { fmtDate, fmtNum, relDays } from "../lib/format";
import { useFocusMemory } from "../lib/navMemory";
import { IS_PHONE, IS_TOUCH } from "../lib/device";
import { Hud } from "../components/Hud";
import { VolcanoScene, rockfallsPerDay } from "../three/VolcanoScene";
import PAGES from "../lib/pages.json";
import { t, tx } from "../lib/i18n";
import { ShareButton } from "../components/ShareButton";
import { viewUrl } from "../lib/share";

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
    if (v) document.title = v.monitored ? t(PAGES.volcano.title, { name: v.name }) : t(PAGES.volcano.titleOther, { name: v.name });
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
          <Link to="/" className="btn back" aria-label={t("All volcanoes")}>
            <span className="back-icon" aria-hidden>←</span>
            <span className="back-text">{t("← All volcanoes")}</span>
          </Link>
          <div className="vhero-top-right">
          <ShareButton kind="volcano" compact get={() => ({ title: document.title, url: viewUrl(`/volcano/${v.slug}`),
            text: v.monitored && v.alert
              ? t("{name} Volcano: Alert Level {level}, eruption risk index {score} ({band}).", { name: v.name, level: v.alert.level, score: Math.round(v.risk.score), band: riskWord(v) })
              : t("{name} Volcano: its eruption history and long-term eruption risk.", { name: v.name }) })} />
          <label className="vpick">
            <span className="sr-only">{t("Go to volcano")}</span>
            <select value={slug} onChange={(e) => navigate(`/volcano/${e.target.value}`)}>
              <optgroup label={t("Monitored daily by PHIVOLCS")}>
                {monitored.map((x) => <option key={x.slug} value={x.slug}>{x.alert ? t("{name} · Alert {level}", { name: x.name, level: x.alert.level }) : x.name}</option>)}
              </optgroup>
              <optgroup label={t("Other active volcanoes")}>
                {others.map((x) => <option key={x.slug} value={x.slug}>{x.name}</option>)}
              </optgroup>
            </select>
          </label>
          </div>
        </div>
        <div className="vhero-title fade-in">
          <div className="eyebrow">{v.province} · {v.region}</div>
          <h1>{v.name}</h1>
          <div className="vhero-sub">
            <span>{t(v.type)}</span>
            <span className="sep" />
            <span className="tabular">{v.elevation.toLocaleString()} m</span>
            <span className="sep" />
            <span>{isErupting(v) ? t("Erupting now") : v.lastEruption?.year ? t("Last eruption {year}", { year: v.lastEruption.year }) : t("No recorded historical eruption")}</span>
          </div>
        </div>
        <div className="vhero-card glass fade-in">
          {v.alert ? (
            <>
              <div className="eyebrow">{t("PHIVOLCS alert level")}</div>
              <div className="al-row">
                <span className="al-num" style={{ color: v.alert.level > 0 ? "var(--ember-5)" : "var(--ink-1)" }}>{v.alert.level}</span>
                <div>
                  <div className="al-label">{ALERT_LABELS[v.alert.level]}</div>
                  <div className="faint mono" style={{ fontSize: 11 }}>{t("as of {date}", { date: fmtDate(v.alert.date) })}</div>
                </div>
              </div>
              <div className="divider" />
            </>
          ) : null}
          <div className="eyebrow">{t("Eruption risk index")}</div>
          <div className="al-row">
            <span className="al-num" style={{ color: bandColor(v.risk.bandIndex) }}>{Math.round(v.risk.score)}</span>
            <div>
              <div className="al-label">{riskWord(v)}</div>
              {isErupting(v) && v.lastEruption?.date && (
                <div className="faint mono" style={{ fontSize: 11 }}>{t("{kind} since {date}", { kind: t(v.lastEruption.kind ?? "Eruption"), date: fmtDate(v.lastEruption.date) })}</div>
              )}
              {v.monitored && <Sparkline values={v.spark} width={120} height={26} />}
            </div>
          </div>
        </div>
        <div className="vhero-cta fade-in">
          <button className="btn cta" onClick={() => document.getElementById("vdata")?.scrollIntoView({ behavior: "smooth" })}>
            {tx("Explore {name}'s data {arrow}", { name: v.name, arrow: <span aria-hidden>↓</span> })}
          </button>
        </div>
        <div className="vhero-tools">
          {nQuakes > 0 && (
            <button className={`btn ${xray ? "on" : ""}`} onClick={() => setXray((x) => !x)}>
              {xray ? t("Show surface") : nQuakes === 1 ? t("X-ray · {n} located earthquake", { n: nQuakes }) : t("X-ray · {n} located earthquakes", { n: nQuakes })}
            </button>
          )}
        </div>
        <div className="scroll-cue mono">{t("Scroll")}</div>
      </section>

      <div id="vdata" />
      {v.monitored && v.latest && (
        <section className="page-section" id="now">
          <div className="section-head">
            <div>
              <div className="eyebrow">{t("Right now")}</div>
              <h2>{t("Latest observations")}</h2>
              <p>{t("From the PHIVOLCS 24-hour bulletin of {date} ({ago}).", { date: fmtDate(v.latest.date), ago: relDays(v.latest.date) })}</p>
            </div>
          </div>
          <div className="grid-tiles">
            <Tile className="tile-alert" label={t("Alert level")} value={v.alert ? `${v.alert.level}` : "n/a"} sub={v.alert ? ALERT_LABELS[v.alert.level] : ""} chip={<AlertChip level={v.alert?.level} compact />} />
            <Tile label={t("Volcanic earthquakes")} value={fmtNum(v.latest.veq)} sub={quakeNote(v.latest.seismicityText)} />
            <Tile label={t("Sulfur dioxide flux")} value={v.latest.so2 != null ? `${fmtNum(v.latest.so2)}` : "n/a"} unit="t/day" sub={v.latest.so2Date ? t("measured {date}", { date: fmtDate(v.latest.so2Date) }) : ""} />
            <Tile label={t("Plume")} value={v.latest.plumeHeight != null ? fmtNum(v.latest.plumeHeight) : "n/a"} unit={v.latest.plumeHeight != null ? "m" : ""} sub={v.latest.plumeText ?? ""} />
            <Tile label={t("Ground deformation")} value="" sub={v.latest.deformation ?? "n/a"} wide />
            {v.latest.glow && <Tile label={t("Crater glow")} value="" sub={v.latest.glow} />}
            {rockfallsPerDay(detail) != null && <Tile label={t("Rockfall events")} value={fmtNum(rockfallsPerDay(detail))} sub={t("past 24 hours")} />}
            {v.latest.lakeTemp != null && <Tile label={t("Crater lake temperature")} value={fmtNum(v.latest.lakeTemp, 1)} unit="°C" sub={v.latest.lakePh != null ? `pH ${v.latest.lakePh}` : ""} />}
          </div>
        </section>
      )}

      <section className="page-section" id="risk">
        <div className="section-head">
          <div>
            <div className="eyebrow">{t("Outlook")}</div>
            <h2>{t("How likely is an eruption?")}</h2>
            <p className="long">{t("The index combines this volcano's long-term eruption frequency with today's monitoring signals, each measured against the volcano's own recent baseline. It was tuned and tested against every eruption PHIVOLCS recorded since bulletins went digital.")}</p>
          </div>
        </div>
        <RiskPanel risk={v.risk} monitored={v.monitored} volcano={v} />
      </section>

      {detail?.series && (
        <section className="page-section" id="record">
          <div className="section-head">
            <div>
              <div className="eyebrow">{t("Monitoring record")}</div>
              <h2>{t("Every daily bulletin, on one timeline")}</h2>
              <p>{IS_TOUCH ? t("Tap or drag across the chart to read any day.") : t("Hover to read any day.")} {t("Eruption onsets from the PHIVOLCS eruption catalog are marked in every row.")}</p>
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
            <div className="eyebrow">{t("History")}</div>
            <h2>{t("Eruption record")}</h2>
            <p>{t("From the PHIVOLCS eruption-history catalog and the Smithsonian Global Volcanism Program.")}</p>
          </div>
        </div>
        {detail ? <EruptionTimeline eruptions={detail.eruptions} /> : null}
      </section>

      {detail?.summary && (
        <section className="page-section about" id="about">
          <div className="section-head">
            <div>
              <div className="eyebrow">{t("About")}</div>
              <h2>{t("Geology")}</h2>
            </div>
          </div>
          <div className="about-grid">
            <div>
              <p className={`summary ${longGeo && !moreGeo ? "clamp" : ""}`}>{detail.summary}</p>
              {longGeo && !moreGeo && <button className="more-link" onClick={() => setMoreGeo(true)}>{t("Read more")}</button>}
            </div>
            <dl className="facts">
              {detail.landform && (<div><dt>{t("Landform")}</dt><dd>{detail.landform}</dd></div>)}
              {detail.rockType && (<div><dt>{t("Dominant rock")}</dt><dd>{detail.rockType}</dd></div>)}
              {detail.tectonic && (<div><dt>{t("Tectonic setting")}</dt><dd>{detail.tectonic}</dd></div>)}
              <div><dt>{t("Coordinates")}</dt><dd className="mono">{v.lat.toFixed(3)}°N, {v.lon.toFixed(3)}°E</dd></div>
              {v.pdzKm && (<div><dt>{t("Permanent Danger Zone")}</dt><dd>{t("{n} km radius", { n: v.pdzKm })}</dd></div>)}
            </dl>
          </div>
          <p className="faint" style={{ fontSize: 12, marginTop: 20 }}>{t("Geological summary: Global Volcanism Program, Smithsonian Institution.")}</p>
        </section>
      )}
      <section className="page-section" style={{ paddingTop: 0 }}>
        <Link to={`/widgets?volcano=${v.slug}`} className="dz-link">{t("Show {name}'s alert level on your website →", { name: v.name })}</Link>
      </section>
    </div>
  );
}

/** The bulletin's seismicity line, unless it only repeats the count ("7 volcanic earthquakes"). */
function quakeNote(text?: string | null) {
  return text && !/^\d+ volcanic earthquakes?$/i.test(text.trim()) ? text : t("past 24 hours");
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
