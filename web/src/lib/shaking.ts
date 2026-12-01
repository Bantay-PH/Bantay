import { t } from "./i18n";
/* Estimated shaking intensity (Modified Mercalli, MMI) from magnitude and
   distance, using the Atkinson & Wald (2007) intensity prediction equation
   (California coefficients). A simplified, isotropic estimate, not a USGS
   ShakeMap, which uses fault geometry, site amplification and felt reports. */

const C = { c1: 12.27, c2: 2.27, c3: 0.1304, c4: -1.3, c5: -0.000707, c6: 1.95, c7: -0.577, h: 14 };

/* The equation wants distance to the rupture, but catalogs give only the
   epicentre. Large quakes break faults tens to hundreds of km long (1990 Luzon
   M7.7: ~125 km), so we use the expected horizontal distance to a rupture of
   Wells & Coppersmith (1994) length, centred on the epicentre, averaged over
   unknown strike. Negligible below ~M6.5. */
const THETAS = Array.from({ length: 16 }, (_, i) => ((i + 0.5) / 16) * (Math.PI / 2));
export function ruptureKm(mag: number): number {
  return 10 ** (-3.22 + 0.69 * mag);
}
export function effectiveKm(mag: number, epiKm: number): number {
  const a = ruptureKm(mag) / 2;
  if (a < 1) return epiKm;
  let s = 0;
  for (const t of THETAS) {
    const along = epiKm * Math.cos(t), across = epiKm * Math.sin(t);
    s += along <= a ? across : Math.hypot(along - a, across);
  }
  return s / THETAS.length;
}

export function mmi(mag: number, epiKm: number, depthKm: number): number {
  const r = effectiveKm(mag, epiKm);
  const d = Math.sqrt(r * r + depthKm * depthKm);
  const R = Math.sqrt(d * d + C.h * C.h);
  const lr = Math.log10(R);
  const B = Math.max(0, Math.log10(R / 50));
  const v = C.c1 + C.c2 * (mag - 6) + C.c3 * (mag - 6) ** 2 + C.c4 * lr + C.c5 * R + C.c6 * B + C.c7 * mag * lr;
  return Math.max(1, Math.min(10, v));
}

/** Epicentral distance (km) at which estimated intensity falls to `level`, or 0 if never reached. */
export function radiusFor(mag: number, depthKm: number, level: number): number {
  if (mmi(mag, 0, depthKm) < level) return 0;
  let lo = 0, hi = 2000;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (mmi(mag, mid, depthKm) >= level) lo = mid;
    else hi = mid;
  }
  return lo;
}

/** Radius (km) of the zone where the estimate rounds to intensity `level` or more, as lists and
    rings show it (IV covers 3.5 to 4.5). */
export const zoneRadius = (mag: number, depthKm: number, level: number) => radiusFor(mag, depthKm, level - 0.5);

/** An earthquake counts as felt when the estimate reaches intensity III (weak: noticed indoors by
    some) in at least one mapped town. Below that, hardly anyone notices. */
export const FELT_MMI = 2.5;

export const MMI_LABEL: Record<number, string> = {
  1: t("Not felt"), 2: t("Weak @shaking"), 3: t("Weak @shaking"), 4: t("Light @shaking"), 5: t("Moderate @shaking"), 6: t("Strong @shaking"), 7: t("Very strong"), 8: t("Severe @shaking"), 9: t("Violent"), 10: t("Extreme"),
};
export const ROMAN = ["", "I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X"];
export const roman = (v: number) => ROMAN[Math.max(1, Math.min(10, Math.round(v)))];
/** What each level typically means for people and buildings (USGS summary, abridged). */
export const MMI_EFFECT: Record<number, string> = {
  3: t("Felt indoors by some, like a passing truck; hanging objects may swing"),
  4: t("Felt indoors by many; dishes rattle"),
  5: t("Felt by nearly everyone; small objects fall"),
  6: t("Felt by all; some plaster cracks, furniture moves"),
  7: t("Damage slight in well-built structures, considerable in poorly built"),
  8: t("Considerable damage in ordinary buildings; partial collapse possible"),
  9: t("Heavy damage even in engineered buildings"),
};

export function kmBetween(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const r = Math.PI / 180;
  const a = Math.sin(((lat2 - lat1) * r) / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(((lon2 - lon1) * r) / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(a));
}

export interface Impacted<T> { place: T; km: number; mmi: number }

export function impactedPlaces<T extends { lat: number; lon: number }>(q: { lat: number; lon: number; depth: number; mag: number }, places: T[], minMmi = 4): Impacted<T>[] {
  const out: Impacted<T>[] = [];
  for (const p of places) {
    const km = kmBetween(q.lat, q.lon, p.lat, p.lon);
    if (km > 800) continue;
    const v = mmi(q.mag, km, q.depth);
    if (v >= minMmi) out.push({ place: p, km, mmi: v });
  }
  return out.sort((a, b) => b.mmi - a.mmi);
}

/** Distance (km) from any point to the nearest of `places`, using a half-degree grid so tens of
    thousands of lookups stay fast. Isotropic shaking is strongest at the nearest town, so this is
    all the felt test needs. */
export function nearestPlaceFinder<T extends { lat: number; lon: number }>(places: T[]) {
  const CELL = 0.5;
  const grid = new Map<number, T[]>();
  const key = (i: number, j: number) => i * 4096 + j;
  for (const p of places) {
    const k = key(Math.floor(p.lat / CELL), Math.floor(p.lon / CELL));
    const c = grid.get(k);
    if (c) c.push(p); else grid.set(k, [p]);
  }
  return (lat: number, lon: number): { km: number; place: T | null } => {
    const ci = Math.floor(lat / CELL), cj = Math.floor(lon / CELL);
    let best = Infinity, at: T | null = null;
    for (let ring = 0; ring <= 16; ring++) {
      if (best <= (ring - 1) * CELL * 100) break; // a farther ring of cells cannot hold anything closer
      for (let i = ci - ring; i <= ci + ring; i++) for (let j = cj - ring; j <= cj + ring; j++) {
        if (Math.max(Math.abs(i - ci), Math.abs(j - cj)) !== ring) continue;
        const c = grid.get(key(i, j));
        if (!c) continue;
        for (const p of c) { const d = kmBetween(lat, lon, p.lat, p.lon); if (d < best) { best = d; at = p; } }
      }
    }
    return { km: best, place: at };
  };
}
