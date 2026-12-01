import { bisector } from "d3-array";
import { scaleLinear, scaleLog, scaleTime } from "d3-scale";
import { line as d3line } from "d3-shape";
import { timeFormat } from "d3-time-format";
import { useMemo, useState } from "react";
import type { Eruption, Series } from "../../lib/data";
import { ALERT_LABELS, alertColor } from "../../lib/data";
import { fmtDate, fmtNum, parseDate } from "../../lib/format";
import { useSize } from "../../lib/useSize";
import { t, tk, tx } from "../../lib/i18n";

type RowKind = "bars" | "line" | "dots" | "levels";
interface RowSpec {
  key: keyof Omit<Series, "date">;
  label: string;
  unit: string;
  kind: RowKind;
  color: string;
  height: number;
  log?: boolean;
  domain?: [number, number];
  refLines?: { value: number; label: string }[];
}

const DAY = 86400000;
const PRESETS = [
  { key: "90d", label: t("90 days"), days: 90 },
  { key: "1y", label: t("1 year"), days: 365 },
  { key: "3y", label: t("3 years"), days: 365 * 3 },
  { key: "all", label: t("All"), days: Infinity },
] as const;

const M = { left: 56, right: 18 };
const fmtTick = timeFormat("%b %Y");
const fmtTickShort = timeFormat("%-d %b");

interface Props {
  series: Series;
  eruptions: Eruption[];
  rows?: RowSpec[];
}

/** A rate with no unit of its own: shown beside the row title, left out of the tooltip. */
const PER_DAY = t("per day");

export const DEFAULT_ROWS: RowSpec[] = [
  { key: "risk", label: t("Eruption risk index"), unit: "", kind: "line", color: "var(--series-4)", height: 110, domain: [0, 100],
    refLines: [{ value: 40, label: t("Elevated") }, { value: 60, label: t("High") }, { value: 80, label: t("Very high") }] },
  { key: "alert", label: t("PHIVOLCS alert level"), unit: "", kind: "levels", color: "", height: 26 },
  { key: "veq", label: t("Volcanic earthquakes"), unit: PER_DAY, kind: "bars", color: "var(--series-1)", height: 120 },
  { key: "so2", label: t("Sulfur dioxide flux"), unit: "t/day", kind: "dots", color: "var(--series-2)", height: 110, log: true },
  { key: "plume", label: t("Plume height"), unit: "m", kind: "dots", color: "var(--series-3)", height: 90 },
];

export function TimeSeriesStrip({ series, eruptions, rows = DEFAULT_ROWS }: Props) {
  const [ref, { width }] = useSize<HTMLDivElement>();
  const [preset, setPreset] = useState<(typeof PRESETS)[number]["key"]>("1y");
  const [hoverT, setHoverT] = useState<number | null>(null);
  const [table, setTable] = useState(false);

  const times = useMemo(() => series.date.map((d) => parseDate(d).getTime()), [series.date]);
  const end = times[times.length - 1] ?? Date.now();
  const days = PRESETS.find((p) => p.key === preset)!.days;
  const start = Math.max(times[0] ?? end, end - days * DAY);
  const i0 = useMemo(() => bisector((t: number) => t).left(times, start), [times, start]);

  const plotW = Math.max(width - M.left - M.right, 10);
  const x = useMemo(() => scaleTime().domain([start, end + DAY]).range([M.left, M.left + plotW]), [start, end, plotW]);
  const spanDays = (end - start) / DAY + 1;
  const binDays = Math.max(1, Math.ceil(spanDays / (plotW / 6)));

  const visibleRows = rows.filter((r) => series[r.key].some((v) => v != null));
  const erupts = eruptions.filter((e) => e.start && parseDate(e.start).getTime() >= start);

  // Per-row (possibly binned) points within range.
  const prepared = useMemo(() => {
    return visibleRows.map((r) => {
      const vals = series[r.key];
      const pts: { t: number; v: number }[] = [];
      if (r.kind === "bars" && binDays > 1) {
        const bins = new Map<number, { s: number; n: number }>();
        for (let i = i0; i < times.length; i++) {
          const v = vals[i];
          if (v == null) continue;
          const b = Math.floor((times[i] - start) / (binDays * DAY));
          const cur = bins.get(b) ?? { s: 0, n: 0 };
          cur.s += v;
          cur.n += 1;
          bins.set(b, cur);
        }
        for (const [b, { s, n }] of bins) pts.push({ t: start + b * binDays * DAY, v: s / n });
      } else {
        for (let i = i0; i < times.length; i++) {
          const v = vals[i];
          if (v != null) pts.push({ t: times[i], v });
        }
      }
      let yDomain: [number, number];
      if (r.domain) yDomain = r.domain;
      else {
        const max = Math.max(...pts.map((p) => p.v), r.log ? 10 : 1);
        const min = r.log ? Math.max(Math.min(...pts.map((p) => p.v).filter((v) => v > 0), max), 1) : 0;
        yDomain = [r.log ? Math.pow(10, Math.floor(Math.log10(min))) : 0, max * 1.08];
      }
      return { r, pts, yDomain };
    });
  }, [visibleRows.map((r) => r.key).join(), series, i0, times, start, binDays]); // eslint-disable-line react-hooks/exhaustive-deps

  const gap = 26;
  let y0 = 34;
  const layout = prepared.map((p) => {
    const top = y0 + 18;
    y0 = top + p.r.height + gap;
    return { ...p, top };
  });
  const totalH = y0 + 6;

  const hoverIdx = hoverT == null ? -1 : Math.min(times.length - 1, bisector((t: number) => t).center(times, hoverT));

  const onMove = (e: React.PointerEvent<SVGRectElement>) => {
    const rect = (e.currentTarget.ownerSVGElement as SVGSVGElement).getBoundingClientRect();
    const t = x.invert(e.clientX - rect.left).getTime();
    setHoverT(Math.min(Math.max(t, start), end));
  };

  const ticks = x.ticks(Math.max(2, Math.floor(plotW / 110)));
  const tickFmt = spanDays <= 120 ? fmtTickShort : fmtTick;

  return (
    <div className="ts-strip" ref={ref}>
      <div className="ts-controls">
        <div className="seg" role="group" aria-label={t("Time range")}>
          {PRESETS.map((p) => (
            <button key={p.key} className={preset === p.key ? "on" : ""} onClick={() => setPreset(p.key)}>
              {p.label}
            </button>
          ))}
        </div>
        <div className="ts-legend">
          <span>{tx("{key} Eruption onset", { key: <i className="erupt-key" /> })}</span>
          {binDays > 1 && <span className="faint">{t("Earthquakes averaged per {n}-day bin", { n: binDays })}</span>}
          <button className="btn" onClick={() => setTable((on) => !on)}>{table ? t("Chart view") : t("Table view")}</button>
        </div>
      </div>

      {table ? (
        <DataTable series={series} rows={visibleRows} from={i0} />
      ) : (
        width > 0 && (
          <div style={{ position: "relative" }}>
            <svg width={width} height={totalH} role="img" aria-label={t("Monitoring time series")} style={{ display: "block", overflow: "visible" }}>
              {/* time axis */}
              {ticks.map((t) => (
                <g key={+t} transform={`translate(${x(t)},0)`}>
                  <line y1={26} y2={totalH - 8} stroke="var(--grid)" />
                  <text y={16} textAnchor="middle" className="axis-text">{tickFmt(t)}</text>
                </g>
              ))}

              {layout.map(({ r, pts, yDomain, top }) => {
                const y = (r.log ? scaleLog() : scaleLinear()).domain(yDomain).range([top + r.height, top]).clamp(true);
                const yTicks = r.kind === "levels" ? [] : r.log ? logTicks(yDomain) : y.ticks(3);
                return (
                  <g key={r.key}>
                    <text x={M.left} y={top - 8} className="row-title">
                      {r.label}
                      {r.unit && <tspan className="row-unit"> · {r.unit}</tspan>}
                    </text>
                    {yTicks.map((v) => (
                      <g key={v}>
                        <line x1={M.left} x2={M.left + plotW} y1={y(v)} y2={y(v)} stroke="var(--grid)" />
                        <text x={M.left - 8} y={y(v)} dy="0.32em" textAnchor="end" className="axis-text">{fmtNum(v)}</text>
                      </g>
                    ))}
                    {r.refLines?.map((rl) => (
                      <g key={rl.label}>
                        <line x1={M.left} x2={M.left + plotW} y1={y(rl.value)} y2={y(rl.value)} stroke="var(--axis)" strokeDasharray="0" opacity={0.6} />
                        <text x={M.left + 6} y={y(rl.value) - 4} className="axis-text">{rl.label}</text>
                      </g>
                    ))}
                    {r.kind === "levels" ? (
                      <Levels pts={pts} x={x} top={top} h={r.height} end={end} />
                    ) : r.kind === "bars" ? (
                      <Bars pts={pts} x={x} y={y} base={top + r.height} binDays={binDays} color={r.color} />
                    ) : r.kind === "line" ? (
                      <LineMark pts={pts} x={x} y={y} color={r.color} top={top} h={r.height} />
                    ) : (
                      <Dots pts={pts} x={x} y={y} color={r.color} />
                    )}
                    {r.kind !== "levels" && (
                      <line x1={M.left} x2={M.left + plotW} y1={top + r.height} y2={top + r.height} stroke="var(--axis)" />
                    )}
                  </g>
                );
              })}

              {/* eruption onsets across all rows */}
              {erupts.map((e, i) => {
                const ex = x(parseDate(e.start!));
                return (
                  <g key={i} pointerEvents="none">
                    <line x1={ex} x2={ex} y1={28} y2={totalH - 8} stroke="var(--ember-5)" strokeWidth={1} opacity={0.55} />
                    <path d={`M${ex - 4},26 L${ex + 4},26 L${ex},32 Z`} fill="var(--ember-5)" />
                  </g>
                );
              })}

              {hoverIdx >= 0 && (
                <line x1={x(times[hoverIdx])} x2={x(times[hoverIdx])} y1={26} y2={totalH - 8} stroke="var(--ink-2)" strokeWidth={1} pointerEvents="none" />
              )}
              <rect
                x={M.left} y={20} width={plotW} height={totalH - 20}
                fill="transparent"
                // touch: a tap or a sideways drag reads a day and the reading stays after the finger
                // lifts (pointerleave fires on lift); vertical swipes still scroll the page
                style={{ touchAction: "pan-y" }}
                onPointerDown={onMove}
                onPointerMove={onMove}
                onPointerLeave={(e) => { if (e.pointerType !== "touch") setHoverT(null); }}
              />
            </svg>
            {hoverIdx >= 0 && (
              <Tooltip
                left={x(times[hoverIdx])}
                width={width}
                date={series.date[hoverIdx]}
                rows={visibleRows.map((r) => ({ r, v: series[r.key][hoverIdx] }))}
                erupt={erupts.find((e) => Math.abs(parseDate(e.start!).getTime() - times[hoverIdx]) < DAY * Math.max(1, binDays / 2))}
              />
            )}
          </div>
        )
      )}
    </div>
  );
}

function logTicks([a, b]: [number, number]) {
  const out: number[] = [];
  for (let p = Math.ceil(Math.log10(a)); Math.pow(10, p) <= b; p++) out.push(Math.pow(10, p));
  return out;
}

type Pts = { t: number; v: number }[];
type Scale = (v: number) => number;

function Bars({ pts, x, y, base, binDays, color }: { pts: Pts; x: (t: number) => number; y: Scale; base: number; binDays: number; color: string }) {
  if (!pts.length) return null;
  const slot = Math.max(1, x(pts[0].t + binDays * DAY) - x(pts[0].t));
  const w = Math.min(24, Math.max(1, slot - 2));
  const r = Math.min(4, w / 2);
  return (
    <g fill={color}>
      {pts.map((p) => {
        const top = y(p.v);
        const h = base - top;
        if (h <= 0.25) return null;
        const left = x(p.t) + (slot - w) / 2;
        const rr = Math.min(r, h);
        return (
          <path
            key={p.t}
            d={`M${left},${base} V${top + rr} Q${left},${top} ${left + rr},${top} H${left + w - rr} Q${left + w},${top} ${left + w},${top + rr} V${base} Z`}
          />
        );
      })}
    </g>
  );
}

function LineMark({ pts, x, y, color, top, h }: { pts: Pts; x: (t: number) => number; y: Scale; color: string; top: number; h: number }) {
  // break the line where there are gaps longer than 3 days
  const gen = d3line<{ t: number; v: number }>()
    .defined((p, i, arr) => i === 0 || p.t - arr[i - 1].t <= 3 * DAY)
    .x((p) => x(p.t))
    .y((p) => y(p.v));
  const d = gen(pts) ?? "";
  const last = pts[pts.length - 1];
  const area = `${d} L${x(last?.t ?? 0)},${top + h} L${x(pts[0]?.t ?? 0)},${top + h} Z`;
  return (
    <g>
      {pts.length > 1 && <path d={area} fill={color} opacity={0.1} />}
      <path d={d} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
      {last && <circle cx={x(last.t)} cy={y(last.v)} r={4} fill={color} stroke="var(--surface-1)" strokeWidth={2} />}
    </g>
  );
}

function Dots({ pts, x, y, color }: { pts: Pts; x: (t: number) => number; y: Scale; color: string }) {
  const gen = d3line<{ t: number; v: number }>()
    .defined((p, i, arr) => i === 0 || p.t - arr[i - 1].t <= 21 * DAY)
    .x((p) => x(p.t))
    .y((p) => y(p.v));
  return (
    <g>
      <path d={gen(pts) ?? ""} fill="none" stroke={color} strokeWidth={1.25} opacity={0.45} />
      {pts.map((p) => (
        <circle key={p.t} cx={x(p.t)} cy={y(p.v)} r={pts.length > 250 ? 2.5 : 4} fill={color} stroke="var(--surface-1)" strokeWidth={pts.length > 250 ? 1 : 2} />
      ))}
    </g>
  );
}

function Levels({ pts, x, top, h, end }: { pts: Pts; x: (t: number) => number; top: number; h: number; end: number }) {
  // collapse consecutive equal levels into segments
  const segs: { a: number; b: number; v: number }[] = [];
  for (const p of pts) {
    const s = segs[segs.length - 1];
    if (s && s.v === p.v && p.t - s.b <= 4 * DAY) s.b = p.t;
    else segs.push({ a: p.t, b: p.t, v: p.v });
  }
  return (
    <g>
      {segs.map((s, i) => {
        const next = segs[i + 1];
        const xa = x(s.a);
        const xb = x(next ? next.a : Math.max(s.b, end) + DAY);
        const w = Math.max(1, xb - xa - 2);
        return (
          <g key={i}>
            <rect x={xa} y={top} width={w} height={h} rx={4} fill={alertColor(s.v)} />
            {w > 34 && (
              <text x={xa + 8} y={top + h / 2} dy="0.34em" className="level-text" fill={s.v >= 3 ? "#0b0b0b" : "#ffffff"}>
                {w > 140 ? t("Level {level} · {label}", { level: s.v, label: ALERT_LABELS[s.v] }) : t("AL {level}", { level: s.v })}
              </text>
            )}
          </g>
        );
      })}
    </g>
  );
}

function Tooltip({ left, width, date, rows, erupt }: {
  left: number; width: number; date: string;
  rows: { r: RowSpec; v: number | null }[]; erupt?: Eruption;
}) {
  const flip = left > width - 240;
  return (
    <div className="tooltip" style={{ top: 40, left: flip ? left - 12 : left + 12, transform: flip ? "translateX(-100%)" : undefined }}>
      <div className="mono" style={{ fontSize: 11, color: "var(--ink-2)", marginBottom: 4 }}>{fmtDate(date)}</div>
      {erupt && <div style={{ marginBottom: 4 }}><i className="erupt-key" /> {t(erupt.kind || tk("Eruption"))}</div>}
      {rows.map(({ r, v }) => (
        <div key={r.key} className="tt-row">
          {r.kind === "levels" ? (
            <i className="tt-key" style={{ background: alertColor(v) }} />
          ) : (
            <i className="tt-key" style={{ background: r.color }} />
          )}
          <span className="muted">{r.label}</span>
          <b className="tabular">
            {v == null ? "n/a" : r.kind === "levels" ? t("Level {level}", { level: v }) : `${fmtNum(v)}${r.unit && r.unit !== PER_DAY ? ` ${r.unit}` : ""}`}
          </b>
        </div>
      ))}
    </div>
  );
}

function DataTable({ series, rows, from }: { series: Series; rows: RowSpec[]; from: number }) {
  const idx = [];
  for (let i = series.date.length - 1; i >= from && idx.length < 400; i--) idx.push(i);
  return (
    <div className="table-wrap">
      <table className="data-table">
        <thead>
          <tr>
            <th>{t("Date")}</th>
            {rows.map((r) => <th key={r.key}>{r.label}{r.unit ? ` (${r.unit})` : ""}</th>)}
          </tr>
        </thead>
        <tbody>
          {idx.map((i) => (
            <tr key={i}>
              <td className="mono">{series.date[i]}</td>
              {rows.map((r) => <td key={r.key} className="tabular">{fmtNum(series[r.key][i])}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
