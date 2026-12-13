/* Loaders for the multi-hazard datasets and the per-place analysis behind the
   area lookup. Everything runs in the browser from static files, plus two live
   calls: AWS terrain tiles (steepness, low-lying land) and Open-Meteo (rainfall). */

import type { FaultCollection, QuakeCatalog, VolcanoSummary } from "./data";
import { LEVEL_WORDS, loadFaults, loadQuakeCatalog, loadVolcanoes } from "./data";
import { gunzipMaybe } from "./gunzip";
import { kmBetween, mmi } from "./shaking";
import { t } from "./i18n";

const base = () => `${import.meta.env.BASE_URL}data/`;
const cache = new Map<string, Promise<unknown>>();
function get<T>(path: string, parse: (r: Response) => Promise<T> = (r) => r.json()): Promise<T> {
  if (!cache.has(path)) cache.set(path, fetch(base() + path).then((r) => { if (!r.ok) throw new Error(path); return parse(r); }));
  return cache.get(path) as Promise<T>;
}

/* ------------------------------------------------------------------ types */
export interface Storm {
  id: string; name: string; local: string | null; season: number; maxWind: number | null; minPres: number | null;
  cat: "TD" | "TS" | "TY" | "STY" | "NA"; notable: boolean; start: string; end: string;
  t: number[]; lat: number[]; lon: number[]; w: (number | null)[];
}
export interface TyphoonTracks { epoch: string; storms: Storm[] }
export interface ActiveStorm {
  id: number; name: string; lat: number; lon: number; alert?: string; from?: string; to?: string; severity?: string; url?: string;
  track: { lon: number; lat: number; time?: string; forecast?: boolean; wind_kmh?: number }[];
}
/* PAGASA categories (10-min sustained wind, km/h). */
const PAGASA = [
  { min: 185, code: "STY", label: t("Super typhoon"), short: t("Super") }, { min: 118, code: "TY", label: t("Typhoon"), short: t("Typhoon") },
  { min: 89, code: "STS", label: t("Severe tropical storm"), short: t("Severe @storm") }, { min: 62, code: "TS", label: t("Tropical storm"), short: t("Storm") },
  { min: 0, code: "TD", label: t("Tropical depression"), short: t("Depression") },
];
const COMPASS = [t("N"), t("NE"), t("E"), t("SE"), t("S"), t("SW"), t("W"), t("NW")];
/** Current strength, category, motion and wind history of a live storm (GDACS). */
export function stormInfo(a: ActiveStorm) {
  const obs = a.track.filter((p) => !p.forecast);
  const fromText = Number(/(\d+(?:\.\d+)?)\s*km\/h/i.exec(a.severity ?? "")?.[1]);
  const lastObs = [...obs].reverse().find((p) => p.wind_kmh != null)?.wind_kmh;
  const windKmh = Number.isFinite(fromText) && fromText > 0 ? fromText : lastObs ?? null;
  const cat = windKmh == null ? null : PAGASA.find((c) => windKmh >= c.min)!;
  let moving: string | null = null, heading: string | null = null, speedKmh: number | null = null;
  if (obs.length >= 2) {
    const p0 = obs[obs.length - 2], p1 = obs[obs.length - 1];
    const dy = p1.lat - p0.lat, dx = (p1.lon - p0.lon) * Math.cos((p1.lat * Math.PI) / 180);
    const deg = ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360;
    const hrs = p0.time && p1.time ? (Date.parse(p1.time) - Date.parse(p0.time)) / 3.6e6 : NaN;
    const kmh = Number.isFinite(hrs) && hrs > 0 ? (Math.hypot(dx, dy) * 111) / hrs : null;
    heading = COMPASS[Math.round(deg / 45) % 8];
    speedKmh = kmh;
    moving = kmh ? t("{heading} at {speed} km/h", { heading, speed: Math.round(kmh) }) : t("{heading}", { heading });
  }
  const winds = a.track.map((p) => p.wind_kmh).filter((w): w is number => w != null);
  return { windKmh, cat, moving, heading, speedKmh, winds, windKt: windKmh == null ? null : windKmh / 1.852 };
}
export interface TyphoonSummary {
  generatedAt: string; years: string; radiusKm: number;
  season?: { year: number; storms: number; typhoons: number;
    latest: { id: string; name: string; local: string | null; start: string; end: string; maxWind: number | null }[] } | null;
  backtest: { train: string; test: string; places: number; spearman: number; yearly_auc: number | null; brier_place: number; brier_uniform: number; deviance_place: number; deviance_uniform: number };
  annual: { season: number[]; storms: number[]; typhoons: number[] };
  monthly: number[];
  active: ActiveStorm[];
  cities: { name: string; lat: number; lon: number; population: number; tyCount: number; tsCount: number; tyPerDecade: number; pYear: number; strongest: string | null; peakMonth: number | null }[];
}
export interface Landslide { date: string; lat: number; lon: number; title: string; trigger: string | null; size: string | null; fatalities: number | null; storm: string | null }
export interface Place {
  name: string; lat: number; lon: number; population: number; province: string; region: string;
  /** City/municipality containing the place (id in admin/munis.json; 0 = unknown). */
  muni: number;
  /** The place IS that city/municipality, so it is judged city-wide. */
  isMuni: boolean;
}
export interface NewsItem { time: string; title: string; summary: string; link: string; hazards: string }
export interface QuakeHistory { time: string[]; lat: number[]; lon: number[]; depth: number[]; mag: number[]; place: string[] }
interface FloodMeta { west: number; east: number; south: number; north: number; step: number; width: number; height: number }

export const loadTyphoonTracks = () => get<TyphoonTracks>("typhoons/tracks.json");
export const loadTyphoonSummary = () => get<TyphoonSummary>("typhoons/summary.json");
export const loadLandslides = () => get<Landslide[]>("hazard/landslides.json");
export const loadNews = () => get<{ source: string; credit: string; items: NewsItem[] }>("news.json");
export const loadQuakeHistory = () => get<QuakeHistory>("quakes/history.json");
export interface FloodEvent {
  id: number; began: string; ended: string | null; cause: string | null; severity: number | null;
  dead: number | null; displaced: number | null; glide: string | null; areaKm2: number; rings: [number, number][][];
}
export const loadFloodEvents = () =>
  get<{ source: string; coverage: [string, string]; note: string; events: FloodEvent[] }>("hazard/flood_events.json");

function inRing(lon: number, lat: number, ring: [number, number][]) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
export const loadPlaces = () =>
  get<{ fields: string[]; rows: [string, number, number, number, string, string, number?, number?][] }>("places.json").then((d) =>
    d.rows.map(([name, lat, lon, population, province, region, muni, isMuni]) =>
      ({ name, lat, lon, population, province, region, muni: muni ?? 0, isMuni: !!isMuni })),
  );

/* ---------------------------------------------------------- municipalities */
type Tri = [number, number, number];
export interface Muni {
  id: number; name: string; province: string | null; lat: number; lon: number; areaKm2: number; bbox: [number, number, number, number] | null;
  /** Share of the municipality's land at >= low / medium / high hazard (UP NOAH); null = not mapped. */
  flood100: Tri | null; flood5: Tri | null; surge4: Tri | null; landslide: Tri | null; debris: Tri | null;
}
let munisP: Promise<Map<number, Muni>> | null = null;
export function loadMunis() {
  if (!munisP) {
    munisP = get<{ rows: [number, string, string | null, number, number, number, Muni["bbox"], Tri | null, Tri | null, Tri | null, Tri | null, Tri | null][] }>("admin/munis.json")
      .then((d) => new Map(d.rows.map(([id, name, province, lat, lon, areaKm2, bbox, flood100, flood5, surge4, landslide, debris]) =>
        [id, { id, name, province, lat, lon, areaKm2, bbox, flood100, flood5, surge4, landslide, debris }])))
      .catch(() => new Map());
  }
  return munisP;
}
let idsP: Promise<{ meta: { west: number; north: number; step: number; width: number; height: number }; ids: Uint16Array } | null> | null = null;
function loadMuniIds() {
  if (!idsP) {
    idsP = Promise.all([
      fetch(base() + "admin/ids.json").then((r) => (r.ok ? r.json() : null)),
      fetch(base() + "admin/ids.bin.gz").then((r) => (r.ok ? gunzipMaybe(r) : null)),
    ]).then(([meta, buf]) => (meta && buf ? { meta, ids: new Uint16Array(buf.buffer, buf.byteOffset, buf.byteLength / 2) } : null)).catch(() => null);
  }
  return idsP;
}
/** City/municipality at a point (~550 m cells). */
export async function muniAt(lat: number, lon: number): Promise<Muni | null> {
  const [g, munis] = await Promise.all([loadMuniIds(), loadMunis()]);
  if (!g) return null;
  const x = Math.floor((lon - g.meta.west) / g.meta.step), y = Math.floor((g.meta.north - lat) / g.meta.step);
  if (x < 0 || y < 0 || x >= g.meta.width || y >= g.meta.height) return null;
  return munis.get(g.ids[y * g.meta.width + x]) ?? null;
}
export const loadMuniShape = (id: number) => get<[number, number][][]>(`admin/shapes/${id}.json`);
export const muniLabel = (m: Muni) => m.name;

/* Shared thresholds so a city and a spot are judged on the same scale.
   Inputs are shares of land (0-1) at >= low / medium / high hazard. */
/** The rating each flood map gives on its own (-1 where there is no map): 100-year rain, 5-year rain, storm surge. */
function floodParts(f100: Shares | null, f5: Shares | null, surge: Shares | null): [number, number, number] {
  return [
    f100 ? (f100.med >= 0.45 ? 4 : f100.med >= 0.25 ? 3 : f100.med >= 0.15 ? 2 : f100.med >= 0.03 || f100.low >= 0.08 ? 1 : 0) : -1,
    f5 ? (f5.med >= 0.35 ? 4 : f5.med >= 0.2 ? 3 : f5.med >= 0.08 ? 2 : 0) : -1, // floods even in frequent rain
    surge ? (surge.med >= 0.4 ? 4 : surge.med >= 0.15 ? 3 : surge.low >= 0.05 ? 2 : surge.low > 0.01 ? 1 : 0) : -1,
  ];
}
export function floodLevelFrom(f100: Shares | null, f5: Shares | null, surge: Shares | null) {
  return Math.max(0, ...floodParts(f100, f5, surge));
}
/** The map that set the flood rating (the first in this order on a tie). */
export function floodDriver(f100: Shares | null, f5: Shares | null, surge: Shares | null): "f100" | "f5" | "surge" {
  const p = floodParts(f100, f5, surge);
  return (["f100", "f5", "surge"] as const)[p.indexOf(Math.max(...p))];
}
function slideLevelFrom(s: Shares | null) {
  if (!s) return null;
  return s.high >= 0.35 || s.med >= 0.75 ? 4 : s.med >= 0.4 || s.high >= 0.15 ? 3 : s.med >= 0.15 ? 2 : s.low >= 0.03 ? 1 : 0;
}
const tri = (t: Tri | null): Shares | null => (t ? { low: t[0], med: t[1], high: t[2] } : null);
/** A town's flood rating (0 Low .. 4 Very high) from its UP NOAH shares, on the scale the area lookup uses. */
export const muniFloodLevel = (m: Muni) => floodLevelFrom(tri(m.flood100), tri(m.flood5), tri(m.surge4));

/* ------------------------------------------------------------ live flood watch */
export interface FloodWatch {
  generatedAt: string; source: string;
  /** the watch window, yesterday first; `today` is the index of today; plus the three days before today */
  days: string[]; today: number; pastDays: string[];
  /** PAGASA 24-hour rainfall classes, mm, and the lower "moderate" tier */
  classes: number[]; watchMm: number;
  /** [town id, wettest day in the window mm, index of that day, forecast mm from today on, mm fallen in the past 3 days] */
  towns: [number, number, number, number, number][];
  townsSampled: number; counts: number[];
  grid: { west: number; east: number; south: number; north: number; step: number; width: number; height: number; wettest: number[] };
  alerts: { id: number; name: string; alert: string | null; from: string | null; to: string | null; lat: number | null; lon: number | null; severity: string | null; url: string | null }[];
}
export const loadFloodWatch = () => get<FloodWatch>("floods/watch.json");
/** How the rain thresholds fared against recorded floods (pipeline/floodwatch_backtest.py). */
export interface FloodBacktest {
  events: number; eventsInArchive: number; controls: number; source: string; window: string; control: string;
  medianWettestDay: { flood: number; control: number }; medianWettest3Days: { flood: number; control: number };
  thresholds: { mm: number; floods: number; controls: number }[]; complete: boolean;
}
export const loadFloodBacktest = () => get<FloodBacktest>("floods/backtest.json");
/** Rain in a day: PAGASA's classes (50 mm heavy, 100 mm intense, 200 mm torrential) plus a lower
    "moderate" tier at 30 mm, because weather models smooth out local downpours. */
export const RAIN_CLASS = [t("Light @rain"), t("Moderate @rain"), t("Heavy"), t("Intense"), t("Torrential")] as const;
export const rainClass = (mm: number) => (mm >= 200 ? 4 : mm >= 100 ? 3 : mm >= 50 ? 2 : mm >= 30 ? 1 : 0);
/** Hours since the watch was generated; past half a day it is treated as stale and hidden. */
export const watchAgeHours = (w: FloodWatch) => (Date.now() - new Date(w.generatedAt).getTime()) / 3600e3;
export const WATCH_STALE_HOURS = 18;

export interface WatchTown {
  muni: Muni; mm: number; day: string;
  /** the wettest day is already past: the rain has fallen */
  fell: boolean; forecast: number; past: number; floodLevel: number;
  /** km2 of the town flooded to medium depth or worse in a 100-year rain */
  floodKm2: number;
}
export interface WatchProvince {
  province: string; mm: number; day: string; fell: boolean;
  /** every town at 30 mm or more; `heavy` at 50 mm or more; `prone` are the heavy ones rated High or Very high for flooding */
  towns: WatchTown[]; heavy: WatchTown[]; prone: WatchTown[]; lat: number; lon: number;
}
export const floodKm2 = (m: Muni) => (m.flood100 ? m.flood100[1] * m.areaKm2 : 0);
export function watchTown(w: FloodWatch, row: FloodWatch["towns"][number], muni: Muni): WatchTown {
  const [, mm, k, forecast, past] = row;
  return { muni, mm, day: w.days[k], fell: k < w.today, forecast, past, floodLevel: muniFloodLevel(muni), floodKm2: floodKm2(muni) };
}
/** Towns with 30 mm or more on their wettest day (fallen yesterday or forecast), grouped by province
    and ranked by rain. */
export function watchByProvince(w: FloodWatch, munis: Map<number, Muni>): WatchProvince[] {
  const by = new Map<string, WatchTown[]>();
  for (const row of w.towns) {
    if (row[1] < w.watchMm) continue;
    const muni = munis.get(row[0]);
    if (!muni) continue;
    const key = (muni.province ?? "").replace(/^NCR,.*$/, "Metro Manila") || muni.name;
    const list = by.get(key);
    if (list) list.push(watchTown(w, row, muni)); else by.set(key, [watchTown(w, row, muni)]);
  }
  return [...by].map(([province, towns]) => {
    towns.sort((a, b) => b.mm - a.mm || b.floodKm2 - a.floodKm2);
    const heavy = towns.filter((t) => t.mm >= w.classes[0]);
    const lead = heavy.length ? heavy : towns;
    return { province, mm: towns[0].mm, day: towns[0].day, fell: towns[0].fell, towns, heavy, prone: heavy.filter((t) => t.floodLevel >= 3),
      lat: lead.reduce((s, t) => s + t.muni.lat, 0) / lead.length, lon: lead.reduce((s, t) => s + t.muni.lon, 0) / lead.length };
  }).sort((a, b) => b.mm - a.mm || b.prone.length - a.prone.length || b.heavy.length - a.heavy.length);
}

let floodP: Promise<{ meta: FloodMeta; data: Uint8Array }> | null = null;
export function loadFlood() {
  if (!floodP) {
    floodP = Promise.all([
      get<FloodMeta>("hazard/flood.json"),
      fetch(base() + "hazard/flood.bin.gz").then(async (r) => {
        const buf = new Uint8Array(await r.arrayBuffer());
        // Some servers send .gz with Content-Encoding: gzip (already inflated by the browser).
        if (buf[0] !== 0x1f || buf[1] !== 0x8b) return buf;
        const ds = new Blob([buf]).stream().pipeThrough(new DecompressionStream("gzip"));
        return new Uint8Array(await new Response(ds).arrayBuffer());
      }),
    ]).then(([meta, data]) => ({ meta, data }));
  }
  return floodP;
}

/* UP NOAH hazard grids (ODbL): 3 bands = % of each ~550 m cell at >= low / medium / high hazard. */
interface GridMeta {
  west: number; east: number; south: number; north: number; step: number; width: number; height: number;
  /** Extents of the province files that were mapped; outside them the grid means "no data", not "no hazard". */
  coverage?: [number, number, number, number][] | null;
}
export type NoahLayer = "flood100" | "flood5" | "surge4" | "debris" | "landslide";
const gridP = new Map<string, Promise<{ meta: GridMeta; data: Uint8Array } | null>>();
export function loadNoah(layer: NoahLayer) {
  if (!gridP.has(layer)) {
    gridP.set(layer, Promise.all([
      fetch(base() + `hazard/noah_${layer}.json`).then((r) => (r.ok ? r.json() : null)),
      fetch(base() + `hazard/noah_${layer}.bin.gz`).then((r) => (r.ok ? gunzipMaybe(r) : null)),
    ]).then(([meta, data]) => (meta && data ? { meta, data } : null)).catch(() => null));
  }
  return gridP.get(layer)!;
}
export interface Shares { low: number; med: number; high: number }
export function gridShares(g: { meta: GridMeta; data: Uint8Array } | null, lat: number, lon: number, radiusKm: number): Shares | null {
  if (!g) return null;
  const { meta, data } = g;
  if (meta.coverage && !meta.coverage.some(([w, s, e, n]) => lon >= w && lon <= e && lat >= s && lat <= n)) return null;
  const plane = meta.width * meta.height;
  const cx = (lon - meta.west) / meta.step, cy = (meta.north - lat) / meta.step;
  const ry = radiusKm / (meta.step * 110.57), rx = radiusKm / (meta.step * 111.32 * Math.cos((lat * Math.PI) / 180));
  let n = 0, a = 0, b = 0, c = 0;
  for (let y = Math.floor(cy - ry); y <= Math.ceil(cy + ry); y++) {
    for (let x = Math.floor(cx - rx); x <= Math.ceil(cx + rx); x++) {
      if (x < 0 || y < 0 || x >= meta.width || y >= meta.height) continue;
      if (((x + 0.5 - cx) / rx) ** 2 + ((y + 0.5 - cy) / ry) ** 2 > 1) continue;
      const i = y * meta.width + x;
      a += data[i]; b += data[plane + i]; c += data[2 * plane + i]; n++;
    }
  }
  return n ? { low: a / n / 100, med: b / n / 100, high: c / n / 100 } : null;
}

export const CAT_LABEL: Record<string, string> = { TD: t("Tropical depression"), TS: t("Tropical storm"), TY: t("Typhoon"), STY: t("Super typhoon"), NA: t("Unrated") };
export const stormLabel = (s: { name: string; local: string | null }) => (s.local ? `${s.name} (${s.local})` : s.name);
export const ktToKmh = (kt: number) => Math.round(kt * 1.852);

/* ------------------------------------------------------------------ search */
const fold = (x: string) => x.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const bare = (x: string) => x.replace(/^(city|municipality) of /, "").replace(/ city$/, "");
export function searchPlaces(all: Place[], q: string, n = 8): Place[] {
  const s = bare(fold(q.trim()));
  if (!s) return [];
  const starts: Place[] = [], contains: Place[] = [];
  for (const p of all) {
    const full = fold(p.name), name = bare(full);
    if (name.startsWith(s) || full.startsWith(s)) starts.push(p);
    else if (full.includes(s) || fold(p.province).replace(/^province of /, "").startsWith(s)) contains.push(p);
    if (starts.length >= n) break;
  }
  return [...starts, ...contains].slice(0, n);
}

/* ------------------------------------------------------------------ geometry */
function segDist(lat: number, lon: number, a: [number, number], b: [number, number]): { km: number; f: number } {
  // local equirectangular projection around the query point
  const k = Math.cos((lat * Math.PI) / 180) * 111.32;
  const ax = (a[1] - lon) * k, ay = (a[0] - lat) * 110.57, bx = (b[1] - lon) * k, by = (b[0] - lat) * 110.57;
  const dx = bx - ax, dy = by - ay;
  const L = dx * dx + dy * dy;
  const f = L > 0 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L)) : 0;
  return { km: Math.hypot(ax + f * dx, ay + f * dy), f };
}

/* ------------------------------------------------------------------ terrain sample */
const T_URL = "https://elevation-tiles-prod.s3.amazonaws.com/terrarium";
async function terrariumTile(z: number, x: number, y: number): Promise<Float32Array> {
  const r = await fetch(`${T_URL}/${z}/${x}/${y}.png`);
  const bmp = await createImageBitmap(await r.blob(), { colorSpaceConversion: "none", premultiplyAlpha: "none" });
  const cv = new OffscreenCanvas(256, 256);
  const cx = cv.getContext("2d", { willReadFrequently: true })!;
  cx.drawImage(bmp, 0, 0);
  const d = cx.getImageData(0, 0, 256, 256).data;
  const e = new Float32Array(65536);
  for (let i = 0; i < 65536; i++) e[i] = d[i * 4] * 256 + d[i * 4 + 1] + d[i * 4 + 2] / 256 - 32768;
  return e;
}

export interface TerrainStats { elevation: number; steepShare: number; moderateShare: number; maxSlope: number; lowShare: number; seaShare5km: number }

export async function terrainStats(lat: number, lon: number, radiusKm = 2): Promise<TerrainStats> {
  const z = 13;
  const n = 2 ** z;
  const fx = ((lon + 180) / 360) * n;
  const fy = ((1 - Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / Math.PI) / 2) * n;
  const tx = Math.floor(fx), ty = Math.floor(fy);
  const tiles = await Promise.all([-1, 0, 1].flatMap((dy) => [-1, 0, 1].map((dx) => terrariumTile(z, tx + dx, ty + dy))));
  const W = 768;
  const big = new Float32Array(W * W);
  tiles.forEach((t, i) => {
    const ox = (i % 3) * 256, oy = Math.floor(i / 3) * 256;
    for (let r = 0; r < 256; r++) big.set(t.subarray(r * 256, r * 256 + 256), (oy + r) * W + ox);
  });
  const px = ((40075016.7 * Math.cos((lat * Math.PI) / 180)) / n) / 256; // ground metres per pixel
  const cx = Math.round((fx - tx + 1) * 256), cy = Math.round((fy - ty + 1) * 256);
  const rPx = Math.min((radiusKm * 1000) / px, 380);
  const seaPx = Math.min(5000 / px, 380);
  const span = Math.ceil(seaPx); // integer pixel bounds (fractional ones index past the array)
  let steep = 0, moderate = 0, low = 0, land = 0, maxSlope = 0, sea = 0, seaN = 0;
  for (let yy = Math.max(1, cy - span); yy < Math.min(W - 1, cy + span); yy++) {
    for (let xx = Math.max(1, cx - span); xx < Math.min(W - 1, cx + span); xx++) {
      const dd = Math.hypot(xx - cx, yy - cy);
      const e = big[yy * W + xx];
      if (dd <= seaPx) { seaN++; if (e <= 0) sea++; }
      if (dd > rPx || e <= 0) continue;
      land++;
      const gx = (big[yy * W + xx + 1] - big[yy * W + xx - 1]) / (2 * px);
      const gy = (big[(yy + 1) * W + xx] - big[(yy - 1) * W + xx]) / (2 * px);
      const s = (Math.atan(Math.hypot(gx, gy)) * 180) / Math.PI;
      maxSlope = Math.max(maxSlope, s);
      if (s > 30) steep++;
      if (s > 15) moderate++;
      if (e < 5) low++;
    }
  }
  return {
    elevation: big[cy * W + cx], steepShare: land ? steep / land : 0, moderateShare: land ? moderate / land : 0,
    maxSlope, lowShare: land ? low / land : 0, seaShare5km: seaN ? sea / seaN : 0,
  };
}

/* ------------------------------------------------------------------ rainfall */
export interface Rainfall { years: string; maxDay: { mm: number; date: string }; wettest: { mm: number; date: string }[]; heavyDaysPerYear: number; annualMm: number }
export async function rainfall(lat: number, lon: number): Promise<Rainfall | null> {
  const end = `${new Date().getFullYear() - 1}-12-31`;
  try {
    const r = await fetch(`https://archive-api.open-meteo.com/v1/archive?latitude=${lat.toFixed(3)}&longitude=${lon.toFixed(3)}&start_date=1980-01-01&end_date=${end}&daily=precipitation_sum&timezone=Asia%2FManila`);
    if (!r.ok) return null;
    const j = await r.json();
    const t: string[] = j.daily.time, p: (number | null)[] = j.daily.precipitation_sum;
    const days = t.map((d, i) => ({ date: d, mm: p[i] ?? 0 }));
    const sorted = [...days].sort((a, b) => b.mm - a.mm);
    // keep the wettest separate events (>= 5 days apart)
    const wettest: { mm: number; date: string }[] = [];
    for (const d of sorted) {
      if (wettest.every((w) => Math.abs(new Date(w.date).getTime() - new Date(d.date).getTime()) > 5 * 86400e3)) wettest.push(d);
      if (wettest.length >= 4) break;
    }
    const years = days.length / 365.25;
    return {
      years: `1980–${end.slice(0, 4)}`, maxDay: sorted[0], wettest,
      heavyDaysPerYear: days.filter((d) => d.mm >= 100).length / years,
      annualMm: days.reduce((s, d) => s + d.mm, 0) / years,
    };
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ the report
   Earthquake: 'strong shaking' = estimated intensity VI+ (USGS 'Strong'). */
export const LEVELS = LEVEL_WORDS;

export interface PlaceReport {
  lat: number; lon: number;
  volcano: { level: number; nearest: { v: VolcanoSummary; km: number; inPdz: boolean }[] };
  quake: {
    level: number;
    strong: Shaking[];
    strongCount: number;
    recentM4: number; recentMax: { mag: number; t: string; km: number } | null;
    /** `unnamed`: the fault map gives no name, so `name` is a numbered placeholder */
    fault: { name: string; km: number; mmax: number; slip: string | null; unnamed: boolean } | null;
  };
  typhoon: {
    level: number; tyCount: number; tsCount: number; perDecade: number; pYear: number; years: string;
    strongest: { storm: Storm; wind: number; km: number } | null;
    recent: { storm: Storm; wind: number; km: number }[];
    months: number[];
  };
  /** City/municipality the point lies in; with scope "muni" the flood and landslide levels are city-wide. */
  muni: Muni | null;
  scope: "muni" | "local";
  flood: {
    level: number; share10: number; share100: number; depth100: number; coastal: boolean; lowShare: number; rain: Rainfall | null;
    /** NOAH shares within 1 km of the point. */
    noah100: Shares | null; noah5: Shares | null; surge: Shares | null; source: "NOAH" | "JRC";
    /** NOAH shares across the whole city/municipality. */
    city: { f100: Shares | null; f5: Shares | null; surge: Shares | null } | null;
    localLevel: number;
    /** Large floods (DFO archive) whose affected-region outline covers the point. */
    events: FloodEvent[]; eventYears: string | null;
  };
  landslide: {
    level: number; steepShare: number; moderateShare: number; maxSlope: number; events: (Landslide & { km: number })[]; deaths: number;
    noah: Shares | null; debris: number | null;
    city: Shares | null; cityDebris: number | null; localLevel: number;
  };
  terrain: TerrainStats | null;
  news: NewsItem[];
}

const clamp4 = (x: number) => Math.max(0, Math.min(4, x));

function faultIndex(f: FaultCollection) {
  const by = new Map<string, { name: string; unnamed: boolean; slip: string | null; pts: [number, number][]; len: number }>();
  f.features.forEach((ft, i) => {
    const name = ft.properties.name || t("Unnamed fault {i}", { i });
    const e = by.get(name) ?? { name, unnamed: !ft.properties.name, slip: ft.properties.slip_type, pts: [], len: 0 };
    const c = ft.geometry.coordinates;
    for (let k = 0; k < c.length; k++) {
      e.pts.push([c[k][1], c[k][0]]);
      if (k) e.len += kmBetween(c[k - 1][1], c[k - 1][0], c[k][1], c[k][0]);
    }
    by.set(name, e);
  });
  return [...by.values()];
}

/** A historical earthquake and its estimated intensity at a place. */
export interface Shaking { time: string; mag: number; depth: number; place: string; lat: number; lon: number; km: number; mmi: number }

/** Earthquakes since 1901 estimated to have shaken a place at `minMmi` or more, strongest first. */
export function shakingAt(history: QuakeHistory, lat: number, lon: number, minMmi: number): Shaking[] {
  const out: Shaking[] = [];
  for (let i = 0; i < history.mag.length; i++) {
    const km = kmBetween(lat, lon, history.lat[i], history.lon[i]);
    if (km > 600) continue;
    const v = mmi(history.mag[i], km, history.depth[i] || 10);
    if (v >= minMmi) out.push({ time: history.time[i], mag: history.mag[i], depth: history.depth[i] || 10, place: history.place[i],
                                lat: history.lat[i], lon: history.lon[i], km, mmi: v });
  }
  return out.sort((a, b) => b.mmi - a.mmi);
}

/** Every storm whose track came within `radiusKm` of a place, with its closest distance and wind there. */
export function stormPassesNear(storms: Storm[], lat: number, lon: number, radiusKm: number) {
  const passes: { storm: Storm; wind: number; km: number }[] = [];
  for (const s of storms) {
    let best = { km: Infinity, wind: 0 };
    for (let k = 0; k < s.lat.length - 1; k++) {
      const { km, f } = segDist(lat, lon, [s.lat[k], s.lon[k]], [s.lat[k + 1], s.lon[k + 1]]);
      if (km < best.km) {
        const w0 = s.w[k] ?? s.w[k + 1] ?? 0, w1 = s.w[k + 1] ?? w0;
        best = { km, wind: w0 + f * (w1 - w0) };
      }
    }
    if (best.km <= radiusKm) passes.push({ storm: s, ...best });
  }
  return passes;
}

export async function analyze(lat: number, lon: number, placeName?: string, province?: string,
  opts: { muniId?: number; scope?: "muni" | "local" } = {}): Promise<PlaceReport> {
  const [n100, n5, nSurge, nDebris, nSlide] = await Promise.all(
    (["flood100", "flood5", "surge4", "debris", "landslide"] as NoahLayer[]).map((l) => loadNoah(l)),
  );
  const munis = await loadMunis();
  const muni = (opts.muniId ? munis.get(opts.muniId) : null) ?? (await muniAt(lat, lon));
  // A town search is judged across the whole municipality; a clicked point or a
  // barangay by its immediate surroundings (1 km).
  const scope: "muni" | "local" = opts.scope === "muni" && muni ? "muni" : "local";
  const R1 = 1; // km
  const noah100 = gridShares(n100, lat, lon, R1), noah5 = gridShares(n5, lat, lon, R1), surge = gridShares(nSurge, lat, lon, R1);
  const slideNoah = gridShares(nSlide, lat, lon, R1), debrisS = gridShares(nDebris, lat, lon, R1);
  const city = muni ? { f100: tri(muni.flood100), f5: tri(muni.flood5), surge: tri(muni.surge4) } : null;
  const [volcanoes, history, catalog, faults, tracks, ty, flood, slides, news, terr, rain, dfo] = await Promise.all([
    loadVolcanoes(), loadQuakeHistory(), loadQuakeCatalog() as Promise<QuakeCatalog>, loadFaults().catch(() => null),
    loadTyphoonTracks(), loadTyphoonSummary(), loadFlood().catch(() => null), loadLandslides().catch(() => []),
    loadNews().catch(() => ({ items: [] as NewsItem[] })), terrainStats(lat, lon).catch(() => null), rainfall(lat, lon),
    loadFloodEvents().catch(() => null),
  ]);
  const floodEvents = (dfo?.events ?? []).filter((e) => e.rings.some((r) => inRing(lon, lat, r)))
    .sort((a, b) => b.began.localeCompare(a.began));

  // --- volcanoes
  const vn = volcanoes.map((v) => ({ v, km: kmBetween(lat, lon, v.lat, v.lon), inPdz: false }))
    .map((x) => ({ ...x, inPdz: !!x.v.pdzKm && x.km <= x.v.pdzKm })).sort((a, b) => a.km - b.km).slice(0, 3);
  const n0 = vn[0];
  const vlevel = !n0 ? 0 : n0.inPdz ? 4 : n0.km < 15 && n0.v.risk.score >= 40 ? 3 : n0.km < 30 ? 2 : n0.km < 60 ? 1 : 0;

  // --- earthquakes: strong shaking since 1901 (estimated MMI VI+)
  const strong = shakingAt(history, lat, lon, 5.5);
  let recentM4 = 0;
  let recentMax: PlaceReport["quake"]["recentMax"] = null;
  for (let i = 0; i < catalog.count; i++) {
    if (catalog.mag[i] < 4) continue;
    const km = kmBetween(lat, lon, catalog.lat[i], catalog.lon[i]);
    if (km > 50) continue;
    recentM4++;
    if (!recentMax || catalog.mag[i] > recentMax.mag) {
      recentMax = { mag: catalog.mag[i], km, t: new Date(new Date(catalog.epoch).getTime() + catalog.t[i] * 86400e3).toISOString().slice(0, 10) };
    }
  }
  let fault: PlaceReport["quake"]["fault"] = null;
  if (faults) {
    for (const f of faultIndex(faults)) {
      for (let k = 0; k < f.pts.length - 1; k++) {
        const d = segDist(lat, lon, f.pts[k], f.pts[k + 1]).km;
        if (!fault || d < fault.km) fault = { name: f.name, km: d, mmax: Math.round((5.08 + 1.16 * Math.log10(Math.max(f.len, 5))) * 10) / 10, slip: f.slip, unnamed: f.unnamed };
      }
    }
  }
  const sc = strong.length;
  let qlevel = sc >= 10 ? 4 : sc >= 5 ? 3 : sc >= 2 ? 2 : sc === 1 ? 1 : 0;
  if (fault && fault.km < 20) qlevel = Math.max(qlevel, 1);
  if (fault && fault.km < 5) qlevel = clamp4(qlevel + 1);

  // --- typhoons: closest approach of every storm since 1980
  const passes = stormPassesNear(tracks.storms, lat, lon, ty.radiusKm);
  const tyPass = passes.filter((p) => p.wind >= 64);
  const tsPass = passes.filter((p) => p.wind >= 34);
  const [y0, y1] = ty.years.split("–").map(Number);
  const years = y1 - y0 + 1;
  const perDecade = (tyPass.length / years) * 10;
  const months = Array(12).fill(0);
  tyPass.forEach((p) => months[new Date(p.storm.start).getUTCMonth()]++);
  // set against the national spread (1,646 towns): about 28% Very low (mostly Mindanao and Palawan), 20% Low,
  // 25% Moderate, 12% High and 15% Very high, the most-hit (northern Luzon, Bicol, Eastern Visayas)
  const tlevel = perDecade >= 5.5 ? 4 : perDecade >= 4.5 ? 3 : perDecade >= 3 ? 2 : perDecade >= 1 ? 1 : 0;

  // --- floods (river) + coastal low-lying
  let share10 = 0, share100 = 0, depth100 = 0;
  if (flood) {
    const { meta, data } = flood;
    const plane = meta.width * meta.height;
    const gx = Math.floor((lon - meta.west) / meta.step), gy = Math.floor((meta.north - lat) / meta.step);
    let n = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const x = gx + dx, y = gy + dy;
      if (x < 0 || y < 0 || x >= meta.width || y >= meta.height) continue;
      const i = y * meta.width + x;
      share10 += data[i] / 200; share100 += data[plane + i] / 200; depth100 = Math.max(depth100, data[2 * plane + i] / 10); n++;
    }
    if (n) { share10 /= n; share100 /= n; }
  }
  const coastal = !!terr && terr.seaShare5km > 0.05;
  const lowShare = terr?.lowShare ?? 0;
  let localLevel: number;
  if (noah100) {
    localLevel = floodLevelFrom(noah100, noah5, surge);
  } else {
    localLevel = share100 >= 0.35 ? 4 : share100 >= 0.15 ? 3 : share100 >= 0.05 ? 2 : share100 > 0.005 ? 1 : 0;
    if (surge) localLevel = Math.max(localLevel, floodLevelFrom(null, null, surge));
  }
  if (!surge && coastal && lowShare >= 0.3) localLevel = Math.max(localLevel, 2);
  let flevel = localLevel;
  if (scope === "muni" && city?.f100) flevel = floodLevelFrom(city.f100, city.f5, city.surge);
  if (rain && rain.heavyDaysPerYear >= 1.5) flevel = clamp4(Math.max(flevel, 1));

  // --- landslides
  const near = slides.map((s) => ({ ...s, km: kmBetween(lat, lon, s.lat, s.lon) })).filter((s) => s.km <= 25).sort((a, b) => a.km - b.km);
  const steep = terr?.steepShare ?? 0;
  let slideLocal = steep >= 0.35 ? 4 : steep >= 0.2 ? 3 : steep >= 0.08 ? 2 : steep >= 0.02 ? 1 : 0;
  slideLocal = Math.max(slideLocal, slideLevelFrom(slideNoah) ?? 0);
  if (debrisS && debrisS.high >= 0.05) slideLocal = Math.max(slideLocal, 2);
  if (near.some((s) => s.km <= 10)) slideLocal = clamp4(slideLocal + 1);
  const citySlide = muni ? tri(muni.landslide) : null;
  const cityDebris = muni?.debris ? muni.debris[2] : null;
  let llevel = slideLocal;
  if (scope === "muni" && citySlide) {
    llevel = slideLevelFrom(citySlide)!;
    if (cityDebris != null && cityDebris >= 0.05) llevel = Math.max(llevel, 2);
  }

  // --- news mentioning the place or province
  const keys = [placeName, province].filter((k): k is string => !!k && k.length > 3).map((k) => k.toLowerCase().replace(/^city of /, ""));
  const items = (news.items || []).filter((n) => keys.some((k) => `${n.title} ${n.summary}`.toLowerCase().includes(k))).slice(0, 6);

  return {
    lat, lon, terrain: terr, news: items, muni, scope,
    volcano: { level: vlevel, nearest: vn },
    quake: { level: qlevel, strong: strong.slice(0, 5), strongCount: sc, recentM4, recentMax, fault },
    typhoon: {
      level: tlevel, tyCount: tyPass.length, tsCount: tsPass.length, perDecade, pYear: 1 - Math.exp(-tyPass.length / years), years: ty.years,
      strongest: [...passes].sort((a, b) => b.wind - a.wind)[0] ?? null,
      recent: [...tyPass].sort((a, b) => b.storm.start.localeCompare(a.storm.start)).slice(0, 4), months,
    },
    flood: { level: flevel, share10, share100, depth100, coastal, lowShare, rain, noah100, noah5, surge, source: noah100 || city?.f100 ? "NOAH" : "JRC", city, localLevel,
             events: floodEvents, eventYears: dfo?.coverage ? dfo.coverage.join("–") : null },
    landslide: { level: llevel, steepShare: steep, moderateShare: terr?.moderateShare ?? 0, maxSlope: terr?.maxSlope ?? 0,
                 events: near.slice(0, 5), deaths: near.reduce((s, e) => s + (e.fatalities ?? 0), 0),
                 noah: slideNoah, debris: debrisS ? debrisS.high : null, city: citySlide, cityDebris, localLevel: slideLocal },
  };
}
