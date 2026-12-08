/* Health facilities and the hazards at each (pipeline/external_health.py).
   Positions come from OpenStreetMap; hospital level, beds and ownership from PhilHealth's list of
   accredited hospitals, matched by name within each town. */
import { kmBetween } from "./shaking";
import { t } from "./i18n";

export type Kind = "hospital" | "infirmary" | "health_centre" | "bhs" | "birthing" | "clinic";

export interface Facility {
  /** index in the file: a stable id for links while the file is unchanged */
  i: number;
  name: string; kind: Kind;
  /** PhilHealth level 1 to 3 for hospitals; 0 for infirmaries; null when not in PhilHealth's list */
  level: number | null; beds: number | null;
  /** G government, P private, null unknown */
  own: "G" | "P" | null;
  lat: number; lon: number; muni: number;
  /** in PhilHealth's list but not found on OpenStreetMap: drawn at its town's centre */
  approx: boolean;
  /** hazard ratings within 1 km, 0 (low) to 4 (very high), on the area lookup's scale; null = not mapped */
  flood: number | null; flood5: number | null; surge: number | null; slide: number | null;
  /** slug of the volcano whose Permanent Danger Zone it is in */
  pdz: string | null;
  /** km to the nearest mapped active fault, when under 25 km */
  faultKm: number | null;
  osm: string | null;
  /** listed by PhilHealth */
  ph: boolean;
}

export interface HealthData {
  generatedAt: string;
  facilities: Facility[];
  stats: { osm: number; philhealth: number; matched: number; approx: number; unplaced: number };
  sources: { osm: { lastModified: string | null }; philhealth: { updatedAsOf: string | null } };
}

let healthP: Promise<HealthData> | null = null;
export function loadHealth(): Promise<HealthData> {
  if (!healthP) {
    healthP = fetch(`${import.meta.env.BASE_URL}data/health/facilities.json`).then((r) => {
      if (!r.ok) throw new Error(`health: ${r.status}`);
      return r.json();
    }).then((d: { generatedAt: string; kinds: Kind[]; fields: string[]; rows: unknown[][]; stats: HealthData["stats"]; sources: HealthData["sources"] }) => {
      const at = (k: string) => d.fields.indexOf(k);
      const F = { name: at("name"), kind: at("kind"), level: at("level"), beds: at("beds"), own: at("own"), lat: at("lat"), lon: at("lon"),
        muni: at("muni"), approx: at("approx"), flood: at("flood"), flood5: at("flood5"), surge: at("surge"), slide: at("slide"),
        pdz: at("pdz"), faultKm: at("faultKm"), osm: at("osm"), ph: at("ph") };
      const facilities = d.rows.map((r, i) => ({
        i, name: r[F.name] as string, kind: d.kinds[r[F.kind] as number], level: r[F.level] as number | null, beds: r[F.beds] as number | null,
        own: r[F.own] as Facility["own"], lat: r[F.lat] as number, lon: r[F.lon] as number, muni: r[F.muni] as number, approx: !!r[F.approx],
        flood: r[F.flood] as number | null, flood5: r[F.flood5] as number | null, surge: r[F.surge] as number | null, slide: r[F.slide] as number | null,
        pdz: r[F.pdz] as string | null, faultKm: r[F.faultKm] as number | null, osm: r[F.osm] as string | null, ph: !!r[F.ph],
      }));
      return { generatedAt: d.generatedAt, facilities, stats: d.stats, sources: d.sources };
    });
    healthP.catch(() => { healthP = null; });
  }
  return healthP;
}

export const KIND_LABEL: Record<Kind, string> = {
  hospital: t("Hospital"), infirmary: t("Infirmary"), health_centre: t("Health centre"),
  bhs: t("Barangay health station"), birthing: t("Birthing home"), clinic: t("Clinic"),
};
export const KIND_PLURAL: Record<Kind, string> = {
  hospital: t("Hospitals"), infirmary: t("Infirmaries"), health_centre: t("Health centres"),
  bhs: t("Barangay health stations"), birthing: t("Birthing homes"), clinic: t("Clinics"),
};
/** Map colours: hospitals brightest, small facilities dimmer. */
export const KIND_COLOR: Record<Kind, string> = {
  hospital: "#7fe3ff", infirmary: "#4fb7d6", health_centre: "#7fd9a6", bhs: "#4f9a76", birthing: "#e49ac8", clinic: "#8a9bb0",
};

/** "Level 3 hospital", "Infirmary", "Hospital, level not listed" */
export function facilityType(f: Facility): string {
  if (f.kind === "hospital" && f.level) return t("Level {n} hospital", { n: f.level });
  if (f.kind === "hospital") return t("Hospital, level not listed");
  return KIND_LABEL[f.kind];
}
export const ownLabel = (f: Facility) => (f.own === "G" ? t("government") : f.own === "P" ? t("private") : null);

/** Hospitals and infirmaries: the places that admit patients. */
export const admits = (f: Facility) => f.kind === "hospital" || f.kind === "infirmary";

/** Facilities nearest a point, by straight-line distance. */
export function nearest(all: Facility[], lat: number, lon: number, keep: (f: Facility) => boolean, n = 1): { f: Facility; km: number }[] {
  const out: { f: Facility; km: number }[] = [];
  for (const f of all) {
    if (!keep(f)) continue;
    // a cheap box test first: 1 degree is about 111 km
    if (out.length >= n && Math.abs(f.lat - lat) * 111 > out[out.length - 1].km) continue;
    const km = kmBetween(lat, lon, f.lat, f.lon);
    if (out.length < n || km < out[out.length - 1].km) {
      out.push({ f, km });
      out.sort((a, b) => a.km - b.km);
      if (out.length > n) out.pop();
    }
  }
  return out;
}

/** The nearest care of each kind that matters for an emergency, from a point. */
export interface NearestCare {
  anyHospital: { f: Facility; km: number } | null;
  level2: { f: Facility; km: number } | null;
  level3: { f: Facility; km: number } | null;
  publicHospital: { f: Facility; km: number } | null;
  centre: { f: Facility; km: number } | null;
}
export function nearestCare(all: Facility[], lat: number, lon: number): NearestCare {
  // only facilities with a real position: one placed at its town's centre has no distance to speak of
  const one = (keep: (f: Facility) => boolean) => nearest(all, lat, lon, (f) => !f.approx && keep(f), 1)[0] ?? null;
  return {
    anyHospital: one(admits),
    level2: one((f) => f.kind === "hospital" && (f.level ?? 0) >= 2),
    level3: one((f) => f.kind === "hospital" && f.level === 3),
    publicHospital: one((f) => admits(f) && f.own === "G"),
    centre: one((f) => f.kind === "health_centre" || f.kind === "bhs"),
  };
}

/** High or very high flood hazard around it (within 1 km), the area lookup's "flood-prone". */
export const floodProne = (f: Facility) => (f.flood ?? 0) >= 3;
/** Floods even in a frequent (5-year) rain. */
export const floodsOften = (f: Facility) => (f.flood5 ?? 0) >= 3;

/** A short list of what threatens a facility, most serious first; empty when nothing stands out. */
export function hazardFlags(f: Facility): string[] {
  const out: string[] = [];
  if (f.pdz) out.push(t("inside a volcano danger zone"));
  if (floodsOften(f)) out.push(t("floods even in a 5-year rain"));
  else if (floodProne(f)) out.push(t("high flood hazard"));
  if ((f.surge ?? 0) >= 3) out.push(t("storm surge zone"));
  if ((f.slide ?? 0) >= 3) out.push(t("landslide-prone"));
  if (f.faultKm != null && f.faultKm < 2) out.push(t("within 2 km of an active fault"));
  return out;
}

export const osmUrl = (f: Facility) => (f.osm ? `https://www.openstreetmap.org/${f.osm}` : null);
