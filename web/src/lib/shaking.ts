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

export const MMI_LABEL: Record<number, string> = {
  1: "Not felt", 2: "Weak", 3: "Weak", 4: "Light", 5: "Moderate", 6: "Strong", 7: "Very strong", 8: "Severe", 9: "Violent", 10: "Extreme",
};
export const ROMAN = ["", "I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X"];
export const roman = (v: number) => ROMAN[Math.max(1, Math.min(10, Math.round(v)))];
/** What each level typically means for people and buildings (USGS summary, abridged). */
export const MMI_EFFECT: Record<number, string> = {
  4: "Felt indoors by many; dishes rattle",
  5: "Felt by nearly everyone; small objects fall",
  6: "Felt by all; some plaster cracks, furniture moves",
  7: "Damage slight in well-built structures, considerable in poorly built",
  8: "Considerable damage in ordinary buildings; partial collapse possible",
  9: "Heavy damage even in engineered buildings",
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
