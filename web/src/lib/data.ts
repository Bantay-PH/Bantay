import { t } from "./i18n";
/* Data contract shared with pipeline/export_web.py. */

export type RiskBand = "Very low" | "Low" | "Moderate" | "High" | "Very high";
/** The five steps, as shown: the eruption risk index bands (by `bandIndex`) and the area lookup's hazard ratings. */
export const LEVEL_WORDS = [t("Very low"), t("Low"), t("Moderate"), t("High"), t("Very high")] as const;
/** Erupting now: the eruption catalog lists the latest eruption as still going on and, for a volcano PHIVOLCS gives
    an alert level, that level is 3 or higher. The catalog can lag: it still listed Mayon's 2026 eruption as ongoing
    on the day PHIVOLCS lowered Mayon to Alert Level 2 (decreased unrest), so PHIVOLCS's level has the last word. */
export const isErupting = (v: { lastEruption?: { ongoing: boolean } | null; alert?: { level: number } | null }) =>
  !!v.lastEruption?.ongoing && (v.alert ? v.alert.level >= 3 : true);
/** The risk band as shown. While a volcano is erupting it says "Erupting now": the index estimates the chance of
    eruptive activity, so a band such as "Very high" only confuses then. */
export const riskWord = (v: { risk: { bandIndex: number }; lastEruption?: { ongoing: boolean } | null; alert?: { level: number } | null }) =>
  isErupting(v) ? t("Erupting now") : LEVEL_WORDS[Math.max(0, Math.min(4, v.risk.bandIndex))];

export interface RiskDriver {
  key: string;
  label: string;
  contribution: number; // log-odds contribution relative to the volcano's baseline
  display: string;      // human-readable current value
}

/** Out-of-sample record of the index for one volcano (bulletin era). */
export interface TrackRecord {
  days: number; eruptionDays: number; positiveRate: number; onsets: number; onsetsFlagged: number;
  auc: number | null; highDays: number; highFollowed: number | null; from: string; to: string;
}

export interface Risk {
  track?: TrackRecord | null;
  score: number;        // 0-100 index
  band: RiskBand;
  bandIndex: number;    // 0..4
  p30: number;          // calibrated probability of an eruption onset within 30 days
  basis: "monitoring" | "base-rate";
  asOf: string | null;
  drivers: RiskDriver[];
  baseRateP30: number;  // long-term background probability for this volcano
}

export interface Alert {
  level: number;
  status: string;
  date: string;
}

export interface Latest {
  date: string;
  veq: number | null;
  so2: number | null;
  so2Date: string | null;
  plumeHeight: number | null;
  plumeText: string | null;
  deformation: string | null;
  seismicityText: string | null;
  glow: string | null;
  lakeTemp: number | null;
  lakePh: number | null;
}

export interface VolcanoSummary {
  slug: string;
  name: string;
  lat: number;
  lon: number;
  elevation: number;
  province: string;
  region: string;
  type: string;
  monitored: boolean;
  pdzKm: number | null;
  alert: Alert | null;
  latest: Latest | null;
  risk: Risk;
  lastEruption: { date: string | null; year: number | null; kind: string | null; ongoing: boolean } | null;
  eruptionCount: number;
  spark: number[]; // risk score, last 90 days
}

export interface Eruption {
  start: string | null;
  end: string | null;
  year: number | null;
  ongoing: boolean;
  kind: string;
  description: string;
  vei: number | null;
  source: "PHIVOLCS" | "GVP";
}

export interface Quake {
  t: string;
  lat: number;
  lon: number;
  depth: number;
  mag: number | null;
  type: string;
}

export interface Series {
  date: string[];
  veq: (number | null)[];
  so2: (number | null)[];
  plume: (number | null)[];
  alert: (number | null)[];
  risk: (number | null)[];
  tremor: (number | null)[];
  rockfall: (number | null)[];
}

export interface BulletinParam { label: string; sublabel?: string; value: string }

export interface Bulletin {
  date: string;
  type: string;
  title: string;
  en: string | null;
  fil: string | null;
  alert: number | null;
  status?: string;
  params?: BulletinParam[];
  body?: string;
}

export interface VolcanoDetail {
  slug: string;
  summary: string | null;
  landform: string | null;
  rockType: string | null;
  tectonic: string | null;
  photo: { url: string; credit: string; caption: string } | null;
  series: Series | null;
  eruptions: Eruption[];
  events: Eruption[]; // eruption days in the bulletin era (chart markers)
  quakes: Quake[];
  latestBulletin: Bulletin | null;
  bulletinCount: number;
}

export interface Manifest {
  generatedAt: string;
  latestBulletinDate: string | null;
  bulletinCount: number;
  firstBulletinDate: string | null;
  sources: { name: string; url: string; note: string }[];
}

export interface ModelReport {
  horizonDays: number;
  trainedOn: string;
  features: { key: string; label: string; coef: number; description: string }[];
  metrics: Record<string, number | string>;
  baselines: Record<string, Record<string, number | string>>;
  events: {
    volcano: string; date: string; kind: string; leadDays: number | null;
    maxScoreBefore: number | null; alertBefore: number | null; detected: boolean;
  }[];
  calibration: { bin: string; predicted: number; observed: number; n: number }[];
  roc: { fpr: number; tpr: number }[];
  notes: string[];
  experiments?: {
    featureSets: Record<string, Record<string, number | string | null>>;
    modelFamilies: Record<string, Record<string, number | string | null>>;
    horizons: Record<string, Record<string, number | string | null>>;
    perVolcano: Record<string, Record<string, number | string | null>>;
  };
}

const cache = new Map<string, Promise<unknown>>();

function getJSON<T>(path: string): Promise<T> {
  if (!cache.has(path)) {
    cache.set(
      path,
      fetch(`${import.meta.env.BASE_URL}data/${path}`).then((r) => {
        if (!r.ok) throw new Error(`${path}: ${r.status}`);
        return r.json();
      }),
    );
  }
  return cache.get(path) as Promise<T>;
}

export const loadVolcanoes = () => getJSON<VolcanoSummary[]>("volcanoes.json");
export const loadVolcano = (slug: string) => getJSON<VolcanoDetail>(`volcano/${slug}.json`);
export const loadBulletins = (slug: string) => getJSON<Bulletin[]>(`bulletins/${slug}.json`);
export const loadManifest = () => getJSON<Manifest>("manifest.json");
export const loadModel = () => getJSON<ModelReport>("model.json");

export const ALERT_LABELS: Record<number, string> = {
  0: t("Normal"),
  1: t("Low-level unrest"),
  2: t("Increased unrest"),
  3: t("Magmatic unrest"),
  4: t("Hazardous eruption imminent"),
  5: t("Hazardous eruption in progress"),
};

export const EMBER = ["#8a4424", "#b2501f", "#d9601e", "#f47a2e", "#ffa766"];
export const NEUTRAL = "#5b636b";

export function alertColor(level: number | null | undefined): string {
  if (level == null || level <= 0) return NEUTRAL;
  return EMBER[Math.min(level, 5) - 1];
}

export function bandColor(bandIndex: number): string {
  return EMBER[Math.max(0, Math.min(4, bandIndex))];
}

/* ---------------------------------------------------------------- earthquakes */

export interface QuakeCatalog {
  epoch: string;
  minMag: number;
  count: number;
  t: number[];      // days since epoch (UTC)
  lat: number[];
  lon: number[];
  depth: number[];
  mag: number[];
}

export interface QuakeEvent { time: string; pht: string; lat: number; lon: number; depth: number; mag: number; place: string }

export interface AftershockOutlook {
  id: string; time: string; mag: number; place: string; lat: number; lon: number; depth: number; ageDays: number;
  next7: { p_m5: number; p_m6: number; p_larger: number; expected_m4: number };
  /** aftershock zone (km), M3+ aftershocks since the mainshock, weekly counts (complete weeks) */
  radiusKm?: number; aftershocks?: number; largestAftershock?: number | null; weekly?: number[]; lastWeek?: number;
  near?: { name: string; province: string | null; km: number };
}

/** Ember step for a magnitude (M6 -> 1 ... M7.5+ -> 4). */
export const magColor = (m: number) => EMBER[Math.max(0, Math.min(4, Math.round((m - 5.5) * 2)))];
/** Ember step for an aftershock probability. */
export const probColor = (p: number) => EMBER[p >= 0.5 ? 4 : p >= 0.2 ? 3 : p >= 0.05 ? 2 : 1];

export interface QuakeCity {
  name: string; lat: number; lon: number; population: number;
  historicalStrong: number; strongest: string | null;
  fault: string | null; faultKm: number | null; faultSlip: string | null; faultMmax: number | null;
}

export interface QuakeSummary {
  generatedAt: string;
  catalog: { source: string; count: number; first: string; last: string };
  recent: QuakeEvent[];
  significant: QuakeEvent[];
  monthly: { month: string[]; count: number[] };
  gutenbergRichter: { m: number; n: number }[];
  aftershock: {
    params: Record<string, number>;
    backtest: { sequences: number; window: string; target: string; observed_rate: number; models: Record<string, Record<string, number | null>> };
    live: AftershockOutlook[];
  };
  cityHazardTest: Record<string, { "ROC AUC": number; Brier: number; "Brier (same chance everywhere)": number; observedShare: number; trainedOn: string; testedOn: string }>;
  cities: QuakeCity[];
}

export interface FaultCollection {
  type: "FeatureCollection";
  features: { geometry: { coordinates: [number, number][] }; properties: { name: string | null; slip_type: string | null } }[];
}

export const loadQuakeCatalog = () => getJSON<QuakeCatalog>("quakes/catalog.json");
export const loadQuakeSummary = () => getJSON<QuakeSummary>("quakes/summary.json");
export const loadFaults = () => getJSON<FaultCollection>("faults.geojson");

/* depth ramp (sequential, one hue, validated): shallow = light, deep = dark */
export const DEPTH_RAMP = ["#cce3fd", "#84b9f3", "#338ced", "#2370cd", "#1757ac"];
export const DEPTH_STOPS = [0, 30, 70, 150, 300]; // km: crustal, interface, intermediate, deep
