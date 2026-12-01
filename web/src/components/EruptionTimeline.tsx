import { scaleLinear } from "d3-scale";
import { useMemo, useState } from "react";
import type { Eruption } from "../lib/data";
import { fmtDate } from "../lib/format";
import { IS_PHONE } from "../lib/device";
import { useSize } from "../lib/useSize";
import { t, tk } from "../lib/i18n";

/** Catalog titles sometimes carry a long list of dates in brackets ("Phreatic (2024 Apr 12,13,…");
    the list is shortened to the eruption type, and the dates show in the entry's date range.
    The result is an eruption kind from the catalog, in English: show it with t(). */
const kindTitle = (k?: string | null) => {
  const s = k || tk("Eruption");
  return s.length > 48 && s.includes("(") ? s.slice(0, s.indexOf("(")).trim() || tk("Eruption") : s;
};
const PHONE_LIST = 5;

/* Long-run eruption record: one dot per eruption on a year axis (size = VEI where
   known), plus a readable list of the most recent eruptions. */
export function EruptionTimeline({ eruptions }: { eruptions: Eruption[] }) {
  const [ref, { width }] = useSize<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const [all, setAll] = useState(!IS_PHONE);
  const items = useMemo(() => eruptions.filter((e) => e.year != null && e.year > 1000).sort((a, b) => a.year! - b.year!), [eruptions]);
  const nowY = new Date().getFullYear();
  const minY = items.length ? Math.min(items[0].year!, nowY - 120) : nowY - 200;
  const x = scaleLinear().domain([Math.floor(minY / 50) * 50, nowY + 2]).range([16, Math.max(width - 16, 40)]);
  const ticks = x.ticks(Math.max(3, Math.floor(width / 110)));
  const recent = [...eruptions].filter((e) => e.start).sort((a, b) => (b.start! > a.start! ? 1 : -1));
  // collapse PHIVOLCS multi-event sequences for the list
  const list: Eruption[] = [];
  for (const e of recent) {
    const prev = list[list.length - 1];
    if (prev && prev.kind === e.kind && prev.description === e.description && prev.source === e.source) continue;
    list.push(e);
    if (list.length >= 12) break;
  }
  const h = hover != null ? items[hover] : null;
  return (
    <div className="eruptions">
      <div className="card" style={{ padding: "18px 18px 10px", position: "relative" }} ref={ref}>
        <div className="eyebrow">{t("Recorded eruptions since {year}", { year: Math.floor(minY / 50) * 50 })}</div>
        {width > 0 && (
          <svg width={width - 36} height={96} style={{ display: "block", marginTop: 10, overflow: "visible" }}>
            <line x1={x.range()[0]} x2={x.range()[1]} y1={56} y2={56} stroke="var(--axis)" />
            {ticks.map((t) => (
              <g key={t} transform={`translate(${x(t)},0)`}>
                <line y1={52} y2={60} stroke="var(--axis)" />
                <text y={80} textAnchor="middle" className="axis-text">{t}</text>
              </g>
            ))}
            {items.map((e, i) => {
              const r = e.vei != null ? 4 + e.vei * 2 : 4;
              return (
                <circle key={i} cx={x(e.year!)} cy={56 - r - 2} r={r}
                  fill={e.ongoing ? "var(--ember-5)" : "var(--ember-3)"} fillOpacity={0.85}
                  stroke="var(--surface-1)" strokeWidth={2}
                  onPointerEnter={() => setHover(i)} onPointerLeave={() => setHover(null)} />
              );
            })}
          </svg>
        )}
        {h && (
          <div className="tooltip" style={{ top: 22, left: Math.min(x(h.year!) + 10, width - 260) }}>
            <div className="mono" style={{ fontSize: 11, color: "var(--ink-2)" }}>{h.start ? fmtDate(h.start) : h.year}</div>
            <div>{t(kindTitle(h.kind))}{h.vei != null ? ` · VEI ${h.vei}` : ""}</div>
            <div className="faint">{h.source}</div>
          </div>
        )}
        <div className="faint" style={{ fontSize: 12 }}>{t("Dot size scales with Volcanic Explosivity Index (VEI) where known.")}</div>
      </div>
      <ol className="eruption-list">
        {(all ? list : list.slice(0, PHONE_LIST)).map((e, i) => (
          <li key={i}>
            <div className="mono when">{e.ongoing
              ? t("{date} · ongoing", { date: e.start ? fmtDate(e.start) : e.year ?? "" })
              : <>{e.start ? fmtDate(e.start) : e.year}{e.end && e.end !== e.start ? ` → ${fmtDate(e.end)}` : ""}</>}</div>
            <div className="what">{t(kindTitle(e.kind))}{e.vei != null ? <span className="faint"> · VEI {e.vei}</span> : null}</div>
            {e.description && <p>{e.description}</p>}
            <div className="faint src">{e.source}</div>
          </li>
        ))}
      </ol>
      {!all && list.length > PHONE_LIST && (
        <button className="btn more-list" onClick={() => setAll(true)}>{t("Show {n} earlier eruptions", { n: list.length - PHONE_LIST })}</button>
      )}
    </div>
  );
}
