import { scaleLinear } from "d3-scale";
import { Link } from "react-router-dom";
import { IS_PHONE } from "../lib/device";
import type { Risk, TrackRecord, VolcanoSummary } from "../lib/data";
import { GLOSSARY } from "../lib/glossary";
import { Term } from "./bits";
import { EMBER, LEVEL_WORDS, bandColor, isErupting, riskWord } from "../lib/data";
import { fmtDate, fmtPct } from "../lib/format";
import { useSize } from "../lib/useSize";
import { t, tx } from "../lib/i18n";

const BANDS = LEVEL_WORDS;

export function RiskGaugeBar({ score, bandIndex }: { score: number; bandIndex: number }) {
  return (
    <div className="gauge" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(score)}
      aria-label={t("Risk index {score} of 100, {band}", { score: Math.round(score), band: BANDS[bandIndex] })}>
      <div className="gauge-track">
        {EMBER.map((c, i) => (
          <span key={c} style={{ background: c, opacity: i <= bandIndex ? 1 : 0.22 }} />
        ))}
      </div>
      <div className="gauge-pin" style={{ left: `${Math.min(99, Math.max(1, score))}%` }} />
      <div className="gauge-labels">
        {BANDS.map((b, i) => (
          <span key={b} className={i === bandIndex ? "on" : ""}>{b}</span>
        ))}
      </div>
    </div>
  );
}

export function RiskPanel({ risk, monitored, volcano }: { risk: Risk; monitored: boolean; volcano: VolcanoSummary }) {
  // Compare today's chance with how often this volcano has actually erupted since daily
  // bulletins began (the same 30-day measure). With too few recent eruptions for a stable
  // rate, fall back to the long-term background and say so.
  const track = risk.track;
  const recent = monitored && track && track.eruptionDays >= 30 ? track.positiveRate : null;
  const since = track?.from.slice(0, 4) ?? "2021";
  const basis = recent ?? risk.baseRateP30;
  const ratio = basis > 0 ? risk.p30 / basis : null;
  return (
    <div className="risk-panel">
      <div className="risk-hero card">
        <div className="eyebrow">{t("Eruption risk index")}</div>
        <div className="risk-figure">
          <span className="hero-num" style={{ textShadow: `0 0 40px ${bandColor(risk.bandIndex)}55` }}>{Math.round(risk.score)}</span>
          <span className="hero-of">/ 100</span>
        </div>
        <div className="risk-band">
          <i style={{ background: bandColor(risk.bandIndex) }} />
          {riskWord(volcano)}
        </div>
        {isErupting(volcano) && volcano.lastEruption?.date && (
          <div className="risk-since faint">{t("{kind} since {date}", { kind: t(volcano.lastEruption.kind ?? "Eruption"), date: fmtDate(volcano.lastEruption.date) })}</div>
        )}
        <RiskGaugeBar score={risk.score} bandIndex={risk.bandIndex} />
        <dl className="risk-facts">
          <div>
            {/* the model counts any eruption day in the next 30 days: while one is going on, that is mostly whether it continues */}
            <dt>{isErupting(volcano) ? t("Chance of eruptive activity in the next 30 days") : t("Chance of an eruption starting within 30 days")}</dt>
            <dd className="tabular">{fmtPct(risk.p30)}</dd>
          </div>
          {recent != null && (
            <div>
              <dt><Term head={t("Typical since {year}", { year: since })} tip={t("The share of days since daily bulletins began in {year} on which an eruption started within the next 30 days. The same measure as today's chance, so the two compare directly.", { year: since })}>{t("Typical since {year}", { year: since })}</Term></dt>
              <dd className="tabular">{fmtPct(recent)}</dd>
            </div>
          )}
          <div>
            <dt><Term head={t("Long-term background")} tip={t("How often this volcano has erupted over recent centuries, as a chance in any 30-day window. The model's starting point before today's signals.")}>{t("Long-term background")}</Term></dt>
            <dd className="tabular">{fmtPct(risk.baseRateP30)}</dd>
          </div>
          {ratio != null && monitored && (
            <div>
              <dt>{recent != null ? t("Compared with its record since {year}", { year: since }) : t("Compared with long-term background")}</dt>
              <dd className="tabular">{ratio >= 0.8 && ratio <= 1.25 ? t("About the same") : ratio > 1 ? t("{x}× higher", { x: ratio.toFixed(ratio >= 10 ? 0 : 1) }) : t("{x}× lower", { x: (1 / ratio).toFixed(1) })}</dd>
            </div>
          )}
        </dl>
        {monitored && risk.track && <Track rec={risk.track} name={volcano.name} />}
        <p className="risk-note">
          {risk.basis === "monitoring"
            ? t("Scored from the PHIVOLCS bulletin of {date}.", { date: fmtDate(risk.asOf) })
            : t("No daily monitoring bulletins are published for this volcano, so the index reflects its long-term eruption record only.")}{" "}
          <Link to="/methodology">{t("How this is calculated →")}</Link>
        </p>
      </div>
      {monitored && risk.drivers.length > 0 && <Drivers risk={risk} />}
      {!monitored && <Background volcano={volcano} risk={risk} />}
    </div>
  );
}

function Drivers({ risk }: { risk: Risk }) {
  const [ref, { width }] = useSize<HTMLDivElement>();
  const items = [...risk.drivers].sort((a, b) => Math.abs(b.contribution) - Math.abs(a.contribution)).slice(0, 8);
  const max = Math.max(0.5, ...items.map((d) => Math.abs(d.contribution)));
  const labelW = Math.min(230, width * 0.42);
  const plotW = Math.max(width - labelW - 70, 60);
  const x = scaleLinear().domain([-max, max]).range([0, plotW]);
  const rowH = 34;
  return (
    <div className="card drivers" ref={ref}>
      <div className="eyebrow">{t("What is moving the index")}</div>
      <p className="muted" style={{ margin: "6px 0 14px", fontSize: 13 }}>{t("Each signal's push on the odds of eruption, relative to this volcano's own normal.")}</p>
      <div className="drivers-legend">
        <span>{tx("{key} Lowers risk", { key: <i style={{ background: "var(--series-1)" }} /> })}</span>
        <span>{tx("{key} Raises risk", { key: <i style={{ background: "var(--ember-4)" }} /> })}</span>
      </div>
      {width > 0 && (
        <svg width={width} height={items.length * rowH + 8} role="img" aria-label={t("Risk drivers")}>
          <line x1={labelW + x(0)} x2={labelW + x(0)} y1={0} y2={items.length * rowH} stroke="var(--axis)" />
          {items.map((d, i) => {
            const y = i * rowH + 6;
            const v = d.contribution;
            const x0 = x(Math.min(0, v)), x1 = x(Math.max(0, v));
            const w = Math.max(x1 - x0, 1.5);
            const change = `${v >= 0 ? "+" : ""}${v.toFixed(2)}`;
            return (
              <g key={d.key} transform={`translate(0,${y})`} data-tip-head={t(d.label)}
                data-tip={v >= 0
                  ? t("{display}. Raises the odds of an eruption ({change} log-odds) compared with this signal at its normal level.", { display: d.display, change })
                  : t("{display}. Lowers the odds of an eruption ({change} log-odds) compared with this signal at its normal level.", { display: d.display, change })}>
                <text x={0} y={9} className="drv-label">{t(d.label)}</text>
                <text x={0} y={24} className="drv-value">{d.display}</text>
                <rect x={labelW + x0} y={4} width={w} height={14} rx={4}
                  fill={v >= 0 ? "var(--ember-4)" : "var(--series-1)"} />
                <text x={labelW + (v >= 0 ? x1 + 6 : x0 - 6)} y={11} dy="0.32em" textAnchor={v >= 0 ? "start" : "end"} className="drv-num tabular">
                  {v >= 0 ? "+" : "−"}{Math.abs(v).toFixed(2)}
                </text>
              </g>
            );
          })}
        </svg>
      )}
    </div>
  );
}

function Background({ volcano, risk }: { volcano: VolcanoSummary; risk: Risk }) {
  const years = new Date().getFullYear() - 1626;
  const n = volcano.eruptionCount;
  const every = n > 0 ? Math.round(years / n) : null;
  const since = volcano.lastEruption?.year ? new Date().getFullYear() - volcano.lastEruption.year : null;
  return (
    <div className="card drivers">
      <div className="eyebrow">{t("Long-term record")}</div>
      <div className="bg-stats">
        <div><b className="tabular">{n}</b><span>{t("recorded eruptions")}</span></div>
        <div><b className="tabular">{every ? `~${every}` : "n/a"}</b><span>{t("years between eruptions, on average since 1626")}</span></div>
        <div><b className="tabular">{since != null ? since : "n/a"}</b><span>{volcano.lastEruption?.year ? t("years since the last eruption ({year})", { year: volcano.lastEruption.year }) : t("years since the last eruption")}</span></div>
      </div>
      <Fold label={t("Why only the long-term record")}><p className="muted" style={{ fontSize: 13, marginTop: 18 }}>
        {t("PHIVOLCS does not publish daily bulletins for {name}, so there is no live signal to score. The index uses only how often it has erupted ({pct}% chance in any 30-day window). If PHIVOLCS raises its alert level, daily bulletins begin and the index will start responding automatically.",
          { name: volcano.name, pct: (risk.baseRateP30 * 100).toFixed(2) })}
      </p></Fold>
    </div>
  );
}

/* How well the index has anticipated this volcano's eruptions, tested on years
   it had not seen. Graded only with enough eruptions to judge. */
const pctS = (x: number) => `${Math.round(x * 100)}%`;
function Track({ rec, name }: { rec: TrackRecord; name: string }) {
  const since = rec.from.slice(0, 4);
  const enough = rec.auc != null && rec.eruptionDays >= 30 && rec.onsets >= 3;
  if (!enough) {
    return (
      <div className="track">
        <div className="track-head"><span className="eyebrow">{t("Track record")}</span><b>{t("Not enough eruptions to test")}</b></div>
        <p>
          {rec.eruptionDays === 0
            ? t("{name} has had no eruptions since daily bulletins began in {year}, too few to test how well the index anticipates them.", { name, year: since })
            : t("{name} has had only a handful of eruption days since daily bulletins began in {year}, too few to test how well the index anticipates them.", { name, year: since })}{" "}
          {t("Its score combines the long-term record with today's bulletin signals.")}
        </p>
      </div>
    );
  }
  const auc = rec.auc!;
  const level = auc >= 0.8 ? 3 : auc >= 0.7 ? 2 : 1;
  const word = ["", t("Weak @skill"), t("Moderate @skill"), t("Strong @skill")][level];
  const g = GLOSSARY["ROC AUC"];
  const highShare = rec.days ? rec.highDays / rec.days : 0;
  return (
    <div className={`track lvl-${level}`}>
      <div className="track-head">
        <span className="eyebrow">{t("Track record")}</span>
        <b><span className="track-bars" aria-hidden>{[1, 2, 3].map((i) => <i key={i} className={i <= level ? "on" : ""} />)}</span>{word}</b>
      </div>
      <div className="track-meter" role="meter" aria-valuemin={50} aria-valuemax={100} aria-valuenow={Math.round(auc * 100)}
        aria-label={t("Tested skill {score} out of 100, where 50 is a coin toss", { score: Math.round(auc * 100) })}>
        <div className="track-rail"><span style={{ width: `${Math.max(0, Math.min(1, (auc - 0.5) / 0.5)) * 100}%` }} /></div>
        <div className="track-scale"><span>{t("Coin toss")}</span><span><Term tip={g.tip} head={t("Tested skill (ROC AUC)")}>{t("Skill {score}", { score: auc.toFixed(2) })}</Term></span><span>{t("Perfect")}</span></div>
      </div>
      <Fold>{level === 1 ? (
        <p>
          {t("{name}'s score mostly reflects how often it has erupted lately: an eruption began within 30 days of {share} of days since {year}. Its day-to-day changes have been a weak guide. Given one day that came before an eruption and one quiet day, the index scored the first higher only {skill} of the time, where a coin toss is 50%.",
            { name, share: pctS(rec.positiveRate), year: since, skill: pctS(auc) })}{" "}
          {rec.highFollowed != null
            ? t("It read High or above on {share} of days, and an eruption followed within 30 days {followed} of the time.", { share: pctS(highShare), followed: pctS(rec.highFollowed) })
            : t("It read High or above on {share} of days.", { share: pctS(highShare) })}{" "}
          {t("Small steam-driven eruptions can come with little warning in the monitored signals.")}
        </p>
      ) : (
        <p>
          {t("Tested on years it had not seen: given one day that came before an eruption and one quiet day, the index scored the first higher {skill} of the time, where a coin toss is 50%.", { skill: pctS(auc) })}{" "}
          {rec.highFollowed != null
            ? t("It flagged {flagged} of {onsets} new eruptions in advance, and when it read High or above an eruption followed within 30 days {followed} of the time.", { flagged: rec.onsetsFlagged, onsets: rec.onsets, followed: pctS(rec.highFollowed) })
            : t("It flagged {flagged} of {onsets} new eruptions in advance.", { flagged: rec.onsetsFlagged, onsets: rec.onsets })}{" "}
          {level === 2 ? t("Treat changes in the score as a rough guide.") : t("Rises in {name}'s score have been a useful warning.", { name })}
        </p>
      )}</Fold>
    </div>
  );
}

/** On phones a long explanation folds away behind a tap; elsewhere it is simply shown. */
function Fold({ children, label = t("How it was tested") }: { children: React.ReactNode; label?: string }) {
  if (!IS_PHONE) return <>{children}</>;
  return (
    <details className="fold">
      <summary>{label}</summary>
      {children}
    </details>
  );
}
