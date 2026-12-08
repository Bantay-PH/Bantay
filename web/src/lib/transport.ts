/* Rail lines, stations and the EDSA Carousel busway (pipeline/transport.py), from OpenStreetMap,
   with the flood hazard around each station on the area lookup's scale. */
import { t } from "./i18n";

export interface Line {
  id: string; name: string; ref: string | null; colour: string | null;
  kind: "light_rail" | "subway" | "train" | "monorail" | "tram" | "busway" | "construction";
  status: "open" | "construction";
  network: string | null; operator: string | null;
  /** [lat, lon] paths */
  paths: [number, number][][];
  /** stations in order along the line, as indexes into `stations` */
  stationIds: number[];
}
export interface Station {
  id: number; name: string; lat: number; lon: number;
  /** indexes into `lines` */
  lines: number[];
  muni: number; kind: "rail" | "busway";
  flood: number | null; flood5: number | null; surge: number | null;
}
export interface Network { generatedAt: string; extractedAt: string; lines: Line[]; stations: Station[] }

let netP: Promise<Network> | null = null;
export function loadNetwork(): Promise<Network> {
  if (!netP) {
    netP = fetch(`${import.meta.env.BASE_URL}data/transport/network.json`).then((r) => {
      if (!r.ok) throw new Error(`transport: ${r.status}`);
      return r.json() as Promise<Network>;
    });
    netP.catch(() => { netP = null; });
  }
  return netP;
}

/** A line's colour on the map: its own where OpenStreetMap gives one, else by kind. */
export function lineColor(l: Line): string {
  if (l.status === "construction") return "#c3ccd6";
  if (l.kind === "busway") return "#ff6b5e"; // OpenStreetMap says "red"; a softer red reads better on the dark map
  if (l.colour && /^#?[0-9a-f]{3,8}$/i.test(l.colour)) return l.colour.startsWith("#") ? l.colour : `#${l.colour}`;
  if (l.colour && /^[a-z]+$/i.test(l.colour)) return l.colour.toLowerCase(); // a colour name such as "orange"
  return l.kind === "train" ? "#c97b4a" : "#7fb2ff";
}

export const KIND_NAME: Record<Line["kind"], string> = {
  light_rail: t("Light rail"), subway: t("Metro"), train: t("Commuter rail"), monorail: t("Monorail"), tram: t("Tram"),
  busway: t("Busway"), construction: t("Under construction"),
};

export const stationFloodsOften = (s: Station) => (s.flood5 ?? 0) >= 3;
export const stationFloodProne = (s: Station) => (s.flood ?? 0) >= 3;

/** Metro Manila, for the page's first view. */
export const METRO_MANILA = { south: 14.33, north: 14.78, west: 120.9, east: 121.15 };
