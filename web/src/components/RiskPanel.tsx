import { scaleLinear } from "d3-scale";
import { Link } from "react-router-dom";
import { IS_PHONE } from "../lib/device";
import type { Risk, TrackRecord, VolcanoSummary } from "../lib/data";
import { GLOSSARY } from "../lib/glossary";
import { Term } from "./bits";
import { EMBER, bandColor } from "../lib/data";
import { fmtDate, fmtPct } from "../lib/format";
import { useSize } from "../lib/useSize";

const BANDS = ["Low", "Guarded", "Elevated", "High", "Very high"];

export function RiskGaugeBar({ score, bandIndex }: { score: number; bandIndex: number }) {
  return (
    <div className="gauge" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(score)}
      aria-label={`Risk index ${Math.round(score)} of 100, ${BANDS[bandIndex]}`}>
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
  const t = risk.track;
  const recent = monitored && t && t.eruptionDays >= 30 ? t.positiveRate : null;
  const since = t?.from.slice(0, 4) ?? "2021";
  const basis = recent ?? risk.baseRateP30;
  const ratio = basis > 0 ? risk.p30 / basis : null;
  return (
    <div className="risk-panel">
      <div className="risk-hero card">
        <div className="eyebrow">Eruption risk index</div>
        <div className="risk-figure">
          <span className="hero-num" style={{ textShadow: `0 0 40px ${bandColor(risk.bandIndex)}55` }}>{Math.round(risk.score)}</span>
          <span className="hero-of">/ 100</span>
        </div>
        <div className="risk-band">
          <i style={{ background: bandColor(risk.bandIndex) }} />
          {risk.band}
        </div>
        <RiskGaugeBar score={risk.score} bandIndex={risk.bandIndex} />
        <dl className="risk-facts">
          <div>
            <dt>Chance of an eruption starting within 30 days</dt>
            <dd className="tabular">{fmtPct(risk.p30)}</dd>
          </div>
          {recent != null && (
            <div>
              <dt><Term head={`Typical since ${since}`} tip={`The share of days since daily bulletins began in ${since} on which an eruption started within the next 30 days. The same measure as today's chance, so the two compare directly.`}>Typical since {since}</Term></dt>
              <dd className="tabular">{fmtPct(recent)}</dd>
            </div>
          )}
          <div>
            <dt><Term head="Long-term background" tip="How often this volcano has erupted over recent centuries, as a chance in any 30-day window. The model's starting point before today's signals.">Long-term background</Term></dt>
            <dd className="tabular">{fmtPct(risk.baseRateP30)}</dd>
          </div>
          {ratio != null && monitored && (
            <div>
              <dt>Compared with {recent != null ? `its record since ${since}` : "long-term background"}</dt>
              <dd className="tabular">{ratio >= 0.8 && ratio <= 1.25 ? "About the same" : ratio > 1 ? `${ratio.toFixed(ratio >= 10 ? 0 : 1)}× higher` : `${(1 / ratio).toFixed(1)}× lower`}</dd>
            </div>
          )}
        </dl>
        {monitored && risk.track && <Track t={risk.track} name={volcano.name} />}
        <p className="risk-note">
          {risk.basis === "monitoring"
            ? <>Scored from the PHIVOLCS bulletin of {fmtDate(risk.asOf)}. </>
            : <>No daily monitoring bulletins are published for this volcano, so the index reflects its long-term eruption record only. </>}
          <Link to="/methodology">How this is calculated →</Link>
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
      <div className="eyebrow">What is moving the index</div>
      <p className="muted" style={{ margin: "6px 0 14px", fontSize: 13 }}>
        Each signal's push on the odds of eruption, relative to this volcano's own normal.
      </p>
      <div className="drivers-legend">
        <span><i style={{ background: "var(--series-1)" }} /> Lowers risk</span>
        <span><i style={{ background: "var(--ember-4)" }} /> Raises risk</span>
      </div>
      {width > 0 && (
        <svg width={width} height={items.length * rowH + 8} role="img" aria-label="Risk drivers">
          <line x1={labelW + x(0)} x2={labelW + x(0)} y1={0} y2={items.length * rowH} stroke="var(--axis)" />
          {items.map((d, i) => {
            const y = i * rowH + 6;
            const v = d.contribution;
            const x0 = x(Math.min(0, v)), x1 = x(Math.max(0, v));
            const w = Math.max(x1 - x0, 1.5);
            return (
              <g key={d.key} transform={`translate(0,${y})`} data-tip-head={d.label}
                data-tip={`${d.display}. ${v >= 0 ? "Raises" : "Lowers"} the odds of an eruption (${v >= 0 ? "+" : ""}${v.toFixed(2)} log-odds) compared with this signal at its normal level.`}>
                <text x={0} y={9} className="drv-label">{d.label}</text>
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
      <div className="eyebrow">Long-term record</div>
      <div className="bg-stats">
        <div><b className="tabular">{n}</b><span>recorded eruptions</span></div>
        <div><b className="tabular">{every ? `~${every}` : "n/a"}</b><span>years between eruptions, on average since 1626</span></div>
        <div><b className="tabular">{since != null ? since : "n/a"}</b><span>years since the last eruption{volcano.lastEruption?.year ? ` (${volcano.lastEruption.year})` : ""}</span></div>
      </div>
      <Fold label="Why only the long-term record"><p className="muted" style={{ fontSize: 13, marginTop: 18 }}>
        PHIVOLCS does not publish daily bulletins for {volcano.name}, so there is no live signal to score. The index uses only how
        often it has erupted ({(risk.baseRateP30 * 100).toFixed(2)}% chance in any 30-day window). If PHIVOLCS raises its alert level,
        daily bulletins begin and the index will start responding automatically.
      </p></Fold>
    </div>
  );
}

/* How well the index has anticipated this volcano's eruptions, tested on years
   it had not seen. Graded only with enough eruptions to judge. */
const pctS = (x: number) => `${Math.round(x * 100)}%`;
function Track({ t, name }: { t: TrackRecord; name: string }) {
  const since = t.from.slice(0, 4);
  const enough = t.auc != null && t.eruptionDays >= 30 && t.onsets >= 3;
  if (!enough) {
    return (
      <div className="track">
        <div className="track-head"><span className="eyebrow">Track record</span><b>Not enough eruptions to test</b></div>
        <p>
          {name} has had {t.eruptionDays === 0 ? "no eruptions" : "only a handful of eruption days"} since daily bulletins began in {since},
          too few to test how well the index anticipates them. Its score combines the long-term record with today's bulletin signals.
        </p>
      </div>
    );
  }
  const auc = t.auc!;
  const level = auc >= 0.8 ? 3 : auc >= 0.7 ? 2 : 1;
  const word = ["", "Weak", "Moderate", "Strong"][level];
  const g = GLOSSARY["ROC AUC"];
  const highShare = t.days ? t.highDays / t.days : 0;
  return (
    <div className={`track lvl-${level}`}>
      <div className="track-head">
        <span className="eyebrow">Track record</span>
        <b><span className="track-bars" aria-hidden>{[1, 2, 3].map((i) => <i key={i} className={i <= level ? "on" : ""} />)}</span>{word}</b>
      </div>
      <div className="track-meter" role="meter" aria-valuemin={50} aria-valuemax={100} aria-valuenow={Math.round(auc * 100)}
        aria-label={`Tested skill ${Math.round(auc * 100)} out of 100, where 50 is a coin toss`}>
        <div className="track-rail"><span style={{ width: `${Math.max(0, Math.min(1, (auc - 0.5) / 0.5)) * 100}%` }} /></div>
        <div className="track-scale"><span>Coin toss</span><span><Term tip={g.tip} head="Tested skill (ROC AUC)">Skill {auc.toFixed(2)}</Term></span><span>Perfect</span></div>
      </div>
      <Fold>{level === 1 ? (
        <p>
          {name}'s score mostly reflects how often it has erupted lately: an eruption began within 30 days of {pctS(t.positiveRate)} of
          days since {since}. Its day-to-day changes have been a weak guide. Given one day that came before an eruption and one quiet
          day, the index scored the first higher only {pctS(auc)} of the time, where a coin toss is 50%. It read High or above on {pctS(highShare)} of
          days{t.highFollowed != null ? `, and an eruption followed within 30 days ${pctS(t.highFollowed)} of the time` : ""}. Small steam-driven
          eruptions can come with little warning in the monitored signals.
        </p>
      ) : (
        <p>
          Tested on years it had not seen: given one day that came before an eruption and one quiet day, the index scored the first higher {pctS(auc)} of
          the time, where a coin toss is 50%. It flagged {t.onsetsFlagged} of {t.onsets} new eruptions in advance
          {t.highFollowed != null ? `, and when it read High or above an eruption followed within 30 days ${pctS(t.highFollowed)} of the time` : ""}.
          {level === 2 ? " Treat changes in the score as a rough guide." : ` Rises in ${name}'s score have been a useful warning.`}
        </p>
      )}</Fold>
    </div>
  );
}

/** On phones a long explanation folds away behind a tap; elsewhere it is simply shown. */
function Fold({ children, label = "How it was tested" }: { children: React.ReactNode; label?: string }) {
  if (!IS_PHONE) return <>{children}</>;
  return (
    <details className="fold">
      <summary>{label}</summary>
      {children}
    </details>
  );
}
