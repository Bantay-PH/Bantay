import { createContext, useContext } from "react";

/* Mutable per-scene vertical exaggeration, updated every frame from the camera
   distance so mountains read at country scale without becoming needles up close.
   Anything placed on the ground (beacons, labels, fault lines) reads from here. */
export interface Exag {
  land: number;
  sea: number;
  unitM: number;
}

export const ExagContext = createContext<Exag>({ land: 1, sea: 1, unitM: 1000 });
export const useExag = () => useContext(ExagContext);

export const groundY = (x: Exag, elevM: number) => ((elevM >= 0 ? elevM * x.land : elevM * x.sea) / x.unitM);

/** Country-scale views: ~14x when the whole archipelago is in frame, ~1.6x up close. */
export function overviewExag(distance: number) {
  const land = Math.min(14, Math.max(1.6, 1.6 * Math.pow(Math.max(distance, 1), 0.42)));
  return { land, sea: Math.max(1, land * 0.25) };
}

/** Contour interval (m) that keeps line density readable at any zoom. */
export function contourFor(distanceUnits: number, unitM: number) {
  const km = (distanceUnits * unitM) / 1000;
  if (km > 800) return 1000;
  if (km > 250) return 500;
  if (km > 80) return 200;
  if (km > 25) return 100;
  if (km > 8) return 50;
  return 20;
}
