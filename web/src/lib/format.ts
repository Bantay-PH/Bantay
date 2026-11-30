import { timeFormat, timeParse } from "d3-time-format";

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
  if (d <= 0) return "today";
  if (d === 1) return "yesterday";
  if (d < 60) return `${d} days ago`;
  if (d < 730) return `${Math.round(d / 30)} months ago`;
  return `${Math.round(d / 365)} years ago`;
}
