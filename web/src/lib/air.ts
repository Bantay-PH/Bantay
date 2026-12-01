/* The air watch: fine-particle haze from the Copernicus atmosphere model, fires seen from space,
   and where the wind carries volcanic gas (pipeline/external_airwatch.py). All of it is
   pre-computed by the data job; the browser only reads files from this site. */

import type { Muni } from "./hazards";
import { t } from "./i18n";

const cache = new Map<string, Promise<unknown>>();
function get<T>(path: string): Promise<T> {
  if (!cache.has(path)) cache.set(path, fetch(`${import.meta.env.BASE_URL}data/${path}`).then((r) => { if (!r.ok) throw new Error(path); return r.json(); }));
  return cache.get(path) as Promise<T>;
}

export interface AirModel {
  generatedAt: string; source: string;
  /** local dates, yesterday first; `today` is the index of today */
  days: string[]; today: number;
  /** DENR's PM2.5 index bands (upper edges, µg/m³), the WHO guideline, and the bands drawn on the map */
  denr: number[]; who: number; edges: number[]; nodes: number;
  /** the model's own grid, row 0 = north; one array per day; -1 = open sea, not sampled */
  grid: { west: number; east: number; south: number; north: number; step: number; width: number; height: number; mean: number[][]; peak: number[][] };
}
/** [lat, lon, time (UTC), fire radiative power MW, high confidence, at night, town id, volcano slug or ""] */
export type FirePoint = [number, number, string, number, number, number, number, string];
export interface Fires { generatedAt: string; source: string; volcanoKm: number; points: FirePoint[] }
export interface GasDay {
  date: string;
  /** where the wind carries the gas: bearing and its compass name; km/h; calm = no clear direction */
  toward: number; towardName: string; speed: number; calm: boolean; surfaceWind: number;
  /** [town id, km from the volcano], nearest first */
  towns: [number, number][];
}
export interface GasVolcano {
  slug: string; name: string; lat: number; lon: number; elevation: number;
  /** latest sulfur dioxide output, tonnes a day, and the volcano's median over all bulletins */
  so2: number; so2Date: string; bulletinDate: string; typical: number;
  plume: string | null; observedDrift: string[]; vogReported: boolean;
  windLevel: string; days: GasDay[];
  /** Taal only: days on which gas output and calm air match the conditions vog has been reported in */
  vogWatch: { date: string; favourable: boolean }[] | null;
}
export interface Gas { generatedAt: string; source: string; wedgeDeg: number; wedgeKm: number; calmKmh: number; calmKm: number; vogFlux: number; vogWind: number; volcanoes: GasVolcano[] }
export interface AirWatch { air?: AirModel; fires?: Fires; gas?: Gas }
export const loadAirWatch = () => get<AirWatch>("air/watch.json");

/** The checks behind the gas watch (pipeline/airwatch_backtest.py). */
export interface AirBacktest {
  drift: Record<string, { name: string; elevation: number; days: number; from: string; to: string; best: string; usualDrift: string; usualWithin45: number;
    levels: Record<string, { within45: number; within22: number; medianDiff: number }> }>;
  vogWeather: { from: string; to: string; days: number; vogDays: number; windOnVogDays: { median: number; upperQuarter: number }; windOnOtherDays: { median: number };
    rule: { flux: number; wind: number; flaggedDays: number; shareOfDays: number; vogOnFlagged: number; vogDaysCaught: number; vogOnAllDays: number } } | null;
  vog: { from: string; to: string; vogDays: number; otherDays: number; so2: { vogMedian: number; otherMedian: number; vogAboveUpperQuarter: number };
    pm25: { vogMedian: number; otherMedian: number; vogAboveUpperQuarter: number } } | null;
  vogHistory: { bulletins: number; vogDays: number; from: string; lastVog: string; byMonth: [string, number][]; byCalendarMonth: number[];
    fluxOnVogDays: { p10: number; median: number }; fluxOtherDaysMedian: number; above1000: { days: number; withVog: number; shareOfVogDays: number } };
  /** per volcano: the share of bulletins in which the plume drifted within 45° of each of the 16 compass directions (north first) */
  driftRose?: Record<string, { bulletins: number; from: string; toward: number[] }>;
}
export const loadAirBacktest = () => get<AirBacktest>("air/backtest.json");

/** Hours since a part of the watch was generated. Each part goes quiet (hidden) once it is stale. */
export const ageHours = (iso: string) => (Date.now() - new Date(iso).getTime()) / 3600e3;
export const AIR_STALE_HOURS = 36;   // the model refreshes twice a day
export const FIRES_STALE_HOURS = 18;
export const GAS_STALE_HOURS = 18;
/** The watch with stale parts removed, so a page never shows old numbers as current. */
export function freshAir(w: AirWatch): AirWatch {
  return {
    air: w.air && ageHours(w.air.generatedAt) <= AIR_STALE_HOURS ? w.air : undefined,
    fires: w.fires && ageHours(w.fires.generatedAt) <= FIRES_STALE_HOURS ? w.fires : undefined,
    gas: w.gas && ageHours(w.gas.generatedAt) <= GAS_STALE_HOURS ? w.gas : undefined,
  };
}

/** DENR's air quality index bands for PM2.5 (24-hour average, DAO 2020-14). */
export const AIR_CLASS = [t("Good"), t("Fair"), t("Unhealthy for sensitive groups"), t("Very unhealthy"), t("Acutely unhealthy"), t("Emergency")] as const;
/** the same bands as they read inside a sentence */
export const AIR_PHRASE = [t("good"), t("fair"), t("unhealthy for sensitive groups"), t("very unhealthy"), t("acutely unhealthy"), t("emergency level")] as const;
/** neutral for good air, then violet brightening as the air gets worse */
export const AIR_TINT = ["#7c8799", "#a48be0", "#c98cf0", "#f08fdc", "#ff9cc0", "#ffe1ee"];
export const airClass = (pm: number, denr: number[] = [25, 35, 45, 55, 90]) => denr.filter((e) => pm > e).length;

export interface AirReading { mean: number; peak: number; cls: number }
/** The model square a point falls in, on one day. Null over open sea or outside the grid. */
export function airAt(a: AirModel, lat: number, lon: number, day: number): AirReading | null {
  const g = a.grid;
  const r = Math.floor((g.north - lat) / g.step), c = Math.floor((lon - g.west) / g.step);
  if (r < 0 || c < 0 || r >= g.height || c >= g.width) return null;
  const mean = g.mean[day]?.[r * g.width + c] ?? -1;
  if (mean < 0) return null;
  return { mean, peak: g.peak[day][r * g.width + c], cls: airClass(mean, a.denr) };
}

export const provinceOf = (m: Muni) => (m.province ?? "").replace(/^NCR,.*$/, "Metro Manila") || m.name;

export interface AirProvince {
  province: string;
  /** the highest daily average among the province's towns, and that square's worst hour */
  mean: number; peak: number; cls: number;
  /** the town in the worst square (the largest one, as a name to show) and where to point the map */
  worst: Muni; lat: number; lon: number; towns: Muni[];
}
/** Every province with its worst model square on a day, haziest first. */
export function airByProvince(a: AirModel, munis: Map<number, Muni>, day: number): AirProvince[] {
  const by = new Map<string, { m: Muni; r: AirReading }[]>();
  for (const m of munis.values()) {
    const r = airAt(a, m.lat, m.lon, day);
    if (!r) continue;
    const k = provinceOf(m), list = by.get(k);
    if (list) list.push({ m, r }); else by.set(k, [{ m, r }]);
  }
  return [...by].map(([province, list]) => {
    list.sort((x, y) => y.r.mean - x.r.mean || y.m.areaKm2 - x.m.areaKm2);
    const top = list[0];
    return { province, mean: top.r.mean, peak: top.r.peak, cls: top.r.cls, worst: top.m, lat: top.m.lat, lon: top.m.lon, towns: list.map((x) => x.m) };
  }).sort((x, y) => y.mean - x.mean || x.province.localeCompare(y.province));
}

export interface FireTown { muni: Muni; n: number; n24: number; latest: string; frp: number; points: FirePoint[] }
/** Heat detections grouped by town, most detections first. Volcanic heat is left out. */
export function firesByTown(f: Fires, munis: Map<number, Muni>): FireTown[] {
  const cut = Date.now() - 24 * 3600e3;
  const by = new Map<number, FireTown>();
  for (const p of f.points) {
    if (p[7]) continue;
    const muni = munis.get(p[6]);
    if (!muni) continue;
    const o = by.get(p[6]) ?? { muni, n: 0, n24: 0, latest: p[2], frp: 0, points: [] };
    o.n++; o.frp += p[3]; o.points.push(p);
    if (new Date(p[2]).getTime() >= cut) o.n24++;
    if (p[2] > o.latest) o.latest = p[2];
    by.set(p[6], o);
  }
  return [...by.values()].sort((a, b) => b.n - a.n || b.frp - a.frp);
}
export function fireCounts(f: Fires) {
  const cut = Date.now() - 24 * 3600e3;
  const fires = f.points.filter((p) => !p[7]);
  const byDay = new Map<string, number>();
  for (const p of fires) {
    // count by Philippine date: the satellites pass in the early afternoon and after midnight
    const d = new Date(new Date(p[2]).getTime() + 8 * 3600e3).toISOString().slice(0, 10);
    byDay.set(d, (byDay.get(d) ?? 0) + 1);
  }
  return { total: fires.length, last24: fires.filter((p) => new Date(p[2]).getTime() >= cut).length,
    volcanic: f.points.length - fires.length, byDay: [...byDay].sort(([a], [b]) => a.localeCompare(b)) };
}

/** Compass names as PHIVOLCS writes them, for showing a direction in words. */
export const COMPASS_NAME: Record<string, string> = {
  north: t("north"), "north-northeast": t("north-northeast"), northeast: t("northeast"), "east-northeast": t("east-northeast"),
  east: t("east"), "east-southeast": t("east-southeast"), southeast: t("southeast"), "south-southeast": t("south-southeast"),
  south: t("south"), "south-southwest": t("south-southwest"), southwest: t("southwest"), "west-southwest": t("west-southwest"),
  west: t("west"), "west-northwest": t("west-northwest"), northwest: t("northwest"), "north-northwest": t("north-northwest"),
};
/** the wind height used for a volcano, as words: "near the ground", "about 1,500 m up" */
export function windHeight(level: string): string {
  if (level === "10m") return t("near the ground");
  const m: Record<string, number> = { "925hPa": 800, "850hPa": 1500, "800hPa": 2000, "700hPa": 3000 };
  return t("about {m} m up", { m: (m[level] ?? 1500).toLocaleString() });
}
const rad = (x: number) => (x * Math.PI) / 180;
export function kmApart(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const a = Math.sin(rad(lat2 - lat1) / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lon2 - lon1) / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(a));
}
/** compass bearing from one point to another, degrees */
export function bearingTo(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dl = rad(lon2 - lon1);
  return ((Math.atan2(Math.sin(dl) * Math.cos(rad(lat2)), Math.cos(rad(lat1)) * Math.sin(rad(lat2)) - Math.sin(rad(lat1)) * Math.cos(rad(lat2)) * Math.cos(dl)) * 180) / Math.PI + 360) % 360;
}
export interface GasExposure { v: GasVolcano; km: number; /** share of bulletins in which the plume drifted this way; null if not known */ share: number | null; downwindToday: boolean }
/** The gas volcanoes within reach of a point: how far, how often the plume has headed its way, and whether the wind does today. */
export function gasNear(gas: Gas, test: AirBacktest | null, lat: number, lon: number): GasExposure[] {
  const out: GasExposure[] = [];
  for (const v of gas.volcanoes) {
    const km = kmApart(v.lat, v.lon, lat, lon);
    if (km > gas.wedgeKm) continue;
    const b = bearingTo(v.lat, v.lon, lat, lon), today = v.days[0];
    const rose = test?.driftRose?.[v.slug];
    const downwindToday = !!today && (today.calm ? km <= gas.calmKm : Math.abs(((b - today.toward + 180) % 360 + 360) % 360 - 180) <= gas.wedgeDeg);
    out.push({ v, km, share: rose ? rose.toward[Math.round(b / 22.5) % 16] : null, downwindToday });
  }
  return out.sort((a, b) => a.km - b.km);
}

/** The gas volcanoes a town is downwind of on a day: [volcano, km]. */
export function downwindOf(gas: Gas, townId: number, date: string): [GasVolcano, number][] {
  const out: [GasVolcano, number][] = [];
  for (const v of gas.volcanoes) {
    const d = v.days.find((x) => x.date === date);
    const hit = d?.towns.find(([id]) => id === townId);
    if (hit) out.push([v, hit[1]]);
  }
  return out;
}
