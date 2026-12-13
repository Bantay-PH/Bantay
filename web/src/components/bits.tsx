import type { ReactNode } from "react";
import { scaleLinear } from "d3-scale";
import { line } from "d3-shape";
import { ALERT_LABELS, LEVEL_WORDS, alertColor, bandColor } from "../lib/data";
import { t } from "../lib/i18n";

export function AlertChip({ level, compact = false }: { level: number | null | undefined; compact?: boolean }) {
  if (level == null) return <span className="level-chip faint">{t("No bulletin")}</span>;
  return (
    <span className="level-chip alert" data-tip-head={t("PHIVOLCS Alert Level {level}", { level })} data-tip={t("{label}. The official 0–5 alert scale for this volcano.", { label: ALERT_LABELS[level] })}>
      <span className="dot" style={{ background: alertColor(level), color: level >= 3 ? "#0b0b0b" : "#fff" }}>{level}</span>
      <span className="lc-text">{compact ? t("Alert {level}", { level }) : ALERT_LABELS[level]}</span>
    </span>
  );
}

export function RiskChip({ score, bandIndex, erupting }: { score: number; bandIndex: number; erupting?: boolean }) {
  const band = erupting ? t("Erupting now") : LEVEL_WORDS[Math.max(0, Math.min(4, bandIndex))];
  return (
    <span className="risk-chip" data-tip-head={t("Risk index {score} · {band}", { score: Math.round(score), band })} data-tip={t("Estimated chance of an eruption starting within 30 days, on a 0–100 scale. An independent model, not an official forecast.")}>
      <i style={{ background: bandColor(bandIndex) }} />
      <b className="tabular">{Math.round(score)}</b>
      <span>{band}</span>
    </span>
  );
}

export function Sparkline({ values, width = 96, height = 26, color = "var(--series-4)", max = 100, label, tipHead }: {
  values: number[]; width?: number; height?: number; color?: string;
  /** top of the y scale (defaults to the 0-100 risk scale; pass the data max for counts) */
  max?: number;
  /** what the line shows: read to screen readers and shown as a tooltip */
  label?: string; tipHead?: string;
}) {
  if (values.length < 2) return <svg width={width} height={height} />;
  const x = scaleLinear().domain([0, values.length - 1]).range([2, width - 4]);
  const y = scaleLinear().domain([0, Math.max(max, ...values)]).range([height - 2, 2]);
  const d = line<number>().x((_, i) => x(i)).y((v) => y(v))(values) ?? "";
  const last = values[values.length - 1];
  return (
    <svg width={width} height={height} aria-hidden={label ? undefined : true} role={label ? "img" : undefined} aria-label={label}
      data-tip={label} data-tip-head={label ? tipHead : undefined}>
      <path d={d} fill="none" stroke="var(--ink-3)" strokeWidth={1.5} strokeLinejoin="round" />
      <circle cx={x(values.length - 1)} cy={y(last)} r={3} fill={color} stroke="var(--surface-1)" strokeWidth={1.5} />
    </svg>
  );
}

/** Chip in the AlertChip slot: a coloured badge plus a short label. */
export function BadgeChip({ badge, color, dark = false, text, tip, tipHead }: { badge: string; color: string; dark?: boolean; text: string; tip?: string; tipHead?: string }) {
  return (
    <span className="level-chip" data-tip={tip} data-tip-head={tip ? tipHead : undefined}>
      <span className="dot wide" style={{ background: color, color: dark ? "#0b0b0b" : "#fff" }}>{badge}</span>
      {text}
    </span>
  );
}

/** Chip in the RiskChip slot: colour square, headline number, short label. */
export function ValueChip({ value, color, text, tip, tipHead }: { value: string; color: string; text: string; tip?: string; tipHead?: string }) {
  return (
    <span className="risk-chip" data-tip={tip} data-tip-head={tip ? tipHead : undefined}>
      <i style={{ background: color }} />
      <b className="tabular">{value}</b>
      <span>{text}</span>
    </span>
  );
}

/** An explained term: dotted underline, site tooltip on hover, keyboard focus or tap. */
export function Term({ tip, head, children, inLink = false }: { tip: string; head?: string; children: ReactNode; inLink?: boolean }) {
  // inside a link the term must not be focusable itself (no interactive content within <a>)
  return <span className="term" tabIndex={inLink ? undefined : 0} data-tip={tip} data-tip-head={head}>{children}</span>;
}
