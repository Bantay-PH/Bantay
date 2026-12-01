import { timeFormat, timeParse } from "d3-time-format";
import { t } from "./i18n";

const parse = timeParse("%Y-%m-%d");
const fmtLong = timeFormat("%-d %b %Y");
const fmtShort = timeFormat("%-d %b");

export const parseDate = (s: string) => parse(s.slice(0, 10)) ?? new Date(s);
export const fmtDate = (s: string | null | undefined) => (s ? fmtLong(parseDate(s)) : "n/a");
export const fmtDay = (s: string) => fmtShort(parseDate(s));

export function fmtNum(v: number | null | undefined, digits = 0): string {
  if (v == null || Number.isNaN(v)) return "n/a";
  if (Math.abs(v) >= 10000) return `${(v / 1000).toFixed(v >= 100000 ? 0 : 1)}K`;
  return v.toLocaleString("en-US", { maximumFractionDigits: digits, minimumFractionDigits: 0 });
}

export function fmtPct(p: number): string {
  if (p < 0.001) return "<0.1%";
  if (p < 0.01) return `${(p * 100).toFixed(1)}%`;
  return `${Math.round(p * 100)}%`;
}

export function daysAgo(s: string | null | undefined, now = new Date()): number | null {
  if (!s) return null;
  return Math.round((now.getTime() - parseDate(s).getTime()) / 86400000);
}

export function relDays(s: string | null | undefined): string {
  const d = daysAgo(s);
  if (d == null) return "n/a";
  if (d <= 0) return t("today");
  if (d === 1) return t("yesterday");
  if (d < 60) return t("{n} days ago", { n: d });
  if (d < 730) return t("{n} months ago", { n: Math.round(d / 30) });
  return t("{n} years ago", { n: Math.round(d / 365) });
}

/** "today", "3 days ago", "about 6 months ago": makes it plain when something happened. */
/** `short` is for narrow list rows: no "about", and the briefest wording each language has. */
export function timeAgo(iso: string, short = false): string {
  const d = Math.floor((Date.now() - new Date(iso).getTime()) / 86400e3);
  if (d < 1) return t("today");
  if (d === 1) return t("yesterday");
  if (d < 60) return short ? t("{n} days ago @short", { n: d }) : t("{n} days ago", { n: d });
  const months = Math.round(d / 30.44);
  if (d < 365 * 2) return short ? t("{n} months ago @short", { n: months }) : t("about {n} months ago", { n: months });
  const years = Math.floor(d / 365.25);
  return short ? t("{n} years ago @short", { n: years }) : t("{n} years ago", { n: years });
}
