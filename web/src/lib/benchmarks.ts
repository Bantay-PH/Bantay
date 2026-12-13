/* Where a place stands among all Philippine cities and municipalities ("towns"), hazard by hazard: the
   area lookup's national comparison. The build (scripts/route-pages.mjs) writes every town's figure for
   each hazard, sorted, to data/benchmarks.json; this ranks the place's own figure against them.

   Each rating gets one short label: "Top 4% nationwide" (among the most exposed quarter of towns),
   "Lowest 12% nationwide" (among the least exposed quarter) or "Typical nationwide". The label's
   tooltip gives the figure, the exact standing and the national median.

   The comparison uses the figure the rating itself rests on, so the two never point opposite ways:
   typhoons a decade, strong shaking since 1901 (not fault distance, which only nudges the earthquake
   rating; it gets its own label in the Earthquakes section), the flood map that set the flood rating,
   mapped landslide-prone land, and the distance to the nearest volcano. If a label would still
   contradict the rating (a Low rating in the top quarter, or High and above in the lowest), it is left out. */
import { bisectLeft, bisectRight, quantileSorted } from "d3-array";
import { useEffect, useState } from "react";
import type { PlaceReport } from "./hazards";
import { floodDriver } from "./hazards";
import { t } from "./i18n";

export type BenchKey = "typhoons" | "shaking" | "fault" | "volcano" | "flood100" | "flood5" | "surge" | "landslide";
export type Benchmarks = Record<BenchKey, number[]> & { towns: number; typhoonYears: number };

let benchP: Promise<Benchmarks | null> | null = null;
/** null when the file is missing (in development, before the first build). */
export function loadBenchmarks(): Promise<Benchmarks | null> {
  if (!benchP) {
    benchP = fetch(`${import.meta.env.BASE_URL}data/benchmarks.json`)
      .then((r) => (r.ok ? r.json() : null))
      .then((b) => (b && Array.isArray(b.typhoons) ? (b as Benchmarks) : null))
      .catch(() => null);
  }
  return benchP;
}

/** The national benchmarks, or null until loaded (and if they are missing). */
export function useBenchmarks() {
  const [b, setB] = useState<Benchmarks | null>(null);
  useEffect(() => {
    let live = true;
    loadBenchmarks().then((x) => live && setB(x));
    return () => { live = false; };
  }, []);
  return b;
}

/** Only the top and the lowest quarter of towns are called out; everything between is typical. */
const QUARTER = 0.75;

interface Spec {
  /** a shorter distance is worse */
  closerWorse: boolean;
  /** what is compared, as the tooltip's heading */
  head: () => string;
  fmt: (v: number, b: Benchmarks) => string;
}
const share = (v: number) => `${Math.round(v * 100)}%`;
const SPEC: Record<BenchKey, Spec> = {
  typhoons: { closerWorse: false, head: () => t("Typhoons a decade within 100 km"), fmt: (v, b) => ((v / b.typhoonYears) * 10).toFixed(1) },
  shaking: { closerWorse: false, head: () => t("Strong-shaking events since 1901"), fmt: (v) => String(Math.round(v)) },
  fault: { closerWorse: true, head: () => t("Nearest active fault"), fmt: (v) => `${Math.round(v)} km` },
  volcano: { closerWorse: true, head: () => t("Distance to the nearest active volcano"), fmt: (v) => `${Math.round(v)} km` },
  flood100: { closerWorse: false, head: () => t("Land flooding 0.5 m+ in a 100-year rain"), fmt: share },
  flood5: { closerWorse: false, head: () => t("Land flooding 0.5 m+ in a 5-year rain"), fmt: share },
  surge: { closerWorse: false, head: () => t("Land in the storm-surge zone"), fmt: share },
  landslide: { closerWorse: false, head: () => t("Land mapped landslide-prone"), fmt: share },
};

export interface BenchLine {
  label: string;
  tone: "top" | "lowest" | "typical";
  tipHead: string;
  tip: string;
  /** names the town when the figure is the whole town's and the rating is a spot's */
  scope?: string;
}

/** `who`: the place as the tooltip names it. `level`: the rating shown beside it, when it rates the same
    thing (null for a town-wide figure under a spot's rating). */
function line(b: Benchmarks, key: BenchKey, x: number, who: string, level: number | null): BenchLine | null {
  const values = b[key];
  if (!values?.length || !Number.isFinite(x)) return null;
  const { closerWorse, head, fmt } = SPEC[key];
  const n = values.length;
  // shares of towns less and more exposed (towns with the same figure are in neither)
  const below = bisectLeft(values, x) / n, above = (n - bisectRight(values, x)) / n;
  const less = closerWorse ? above : below, more = closerWorse ? below : above;
  const tone = less >= QUARTER ? "top" : more >= QUARTER ? "lowest" : "typical";
  if (level != null && ((level >= 3 && tone === "lowest") || (level === 0 && tone === "top"))) return null;
  // "top 4%" counts the place and every town tied with it, rounded up
  const pct = (s: number) => `${Math.max(1, 100 - Math.floor(s * 100))}%`;
  const label = tone === "top" ? t("Top {pct} nationwide", { pct: pct(less) })
    : tone === "lowest" ? t("Lowest {pct} nationwide", { pct: pct(more) })
    : t("Typical nationwide");
  const vars = { place: who, value: fmt(x, b), total: n.toLocaleString(), median: fmt(quantileSorted(values, 0.5) ?? 0, b) };
  const tip = less >= more
    ? t("{place}: {value}, more exposed than {pct} of {total} towns. National median: {median}.", { ...vars, pct: `${Math.floor(less * 100)}%` })
    : t("{place}: {value}, less exposed than {pct} of {total} towns. National median: {median}.", { ...vars, pct: `${Math.floor(more * 100)}%` });
  return { label, tone, tipHead: head(), tip };
}

export interface NationalLines {
  typhoon: BenchLine | null; flood: BenchLine | null; landslide: BenchLine | null; quake: BenchLine | null; volcano: BenchLine | null;
  /** for the Earthquakes section: the nearest active fault against every town's */
  fault: BenchLine | null;
}

/** The national comparison for each rating in a dossier. `name` is the place as the dossier titles it. */
export function nationalLines(b: Benchmarks, r: PlaceReport, name: string): NationalLines {
  const cityWide = r.scope === "muni" && !!r.muni;
  const town = r.muni?.name ?? "";
  // flood and landslide shares are compared town with town: a spot is shown its town's standing
  const whole = (l: BenchLine | null) => (l && !cityWide ? { ...l, scope: t("{place} as a whole", { place: town }) } : l);
  const who = cityWide ? name : town;

  let flood: BenchLine | null = null;
  const fc = r.flood.city;
  if (r.muni && fc?.f100) {
    const d = floodDriver(fc.f100, fc.f5, fc.surge), level = cityWide ? r.flood.level : null;
    flood = whole(d === "surge" && fc.surge ? line(b, "surge", fc.surge.low, who, level)
      : d === "f5" && fc.f5 ? line(b, "flood5", fc.f5.med, who, level)
      : line(b, "flood100", fc.f100.med, who, level));
  }
  const lc = r.landslide.city;
  const landslide = r.muni && lc ? whole(line(b, "landslide", lc.low, who, cityWide ? r.landslide.level : null)) : null;

  // typhoon counts compare only over the same years of record
  const [y0, y1] = r.typhoon.years.split("–").map(Number);
  const typhoon = y1 - y0 + 1 === b.typhoonYears ? line(b, "typhoons", r.typhoon.tyCount, name, r.typhoon.level) : null;
  const quake = line(b, "shaking", r.quake.strongCount, name, r.quake.level);
  const v0 = r.volcano.nearest[0];
  const volcano = v0 ? line(b, "volcano", v0.km, name, r.volcano.level) : null;
  const fault = r.quake.fault ? line(b, "fault", r.quake.fault.km, name, null) : null;
  return { typhoon, flood, landslide, quake, volcano, fault };
}
