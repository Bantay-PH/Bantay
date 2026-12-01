/* Heightmaps produced by pipeline/terrain.py: packed Uint16 grid + JSON metadata. */
import { gunzipMaybe } from "./gunzip";

export interface TerrainMeta {
  width: number;
  height: number;
  minElevation: number;
  maxElevation: number;
  groundWidthM: number;
  groundHeightM: number;
  bounds: { west: number; south: number; east: number; north: number };
  center?: { lat: number; lon: number };
}

export interface Terrain {
  meta: TerrainMeta;
  elevation: Float32Array; // metres, row-major north->south
  /** mercator box of the grid, for lon/lat -> uv */
  merc: { x0: number; y0: number; x1: number; y1: number };
}

const R = 6378137;
export const mercX = (lon: number) => (lon * Math.PI) / 180 * R;
export const mercY = (lat: number) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) * R;

/** Undo pack() in pipeline/terrain.py. `bytes` holds the high byte of every cell, then the low bytes;
    each cell is stored as its difference from the cells to its west and north, modulo 65536. */
export function unpackHeights(bytes: Uint8Array, width: number, height: number): Uint16Array {
  const n = width * height;
  if (bytes.length !== 2 * n) throw new Error(`terrain: ${bytes.length} bytes for a ${width}x${height} grid`);
  const q = new Uint16Array(n); // sums wrap at 65536 by themselves
  for (let i = 0; i < n; i++) q[i] = (bytes[i] << 8) | bytes[n + i];
  for (let i = width; i < n; i++) q[i] += q[i - width]; // add back the row to the north
  for (let row = 0; row < n; row += width) {
    for (let i = row + 1; i < row + width; i++) q[i] += q[i - 1]; // then the cell to the west
  }
  return q;
}

const cache = new Map<string, Promise<Terrain>>();

export function loadTerrain(name: string): Promise<Terrain> {
  if (!cache.has(name)) {
    const base = `${import.meta.env.BASE_URL}terrain/${name}`;
    cache.set(
      name,
      Promise.all([
        fetch(`${base}.json`).then((r) => r.json() as Promise<TerrainMeta>),
        fetch(`${base}.bin.gz`).then(gunzipMaybe),
      ]).then(([meta, bytes]) => {
        const q = unpackHeights(bytes, meta.width, meta.height);
        const elevation = new Float32Array(q.length);
        const span = meta.maxElevation - meta.minElevation;
        for (let i = 0; i < q.length; i++) elevation[i] = meta.minElevation + (q[i] / 65535) * span;
        const b = meta.bounds;
        return {
          meta,
          elevation,
          merc: { x0: mercX(b.west), x1: mercX(b.east), y0: mercY(b.south), y1: mercY(b.north) },
        };
      }),
    );
  }
  return cache.get(name)!;
}

/** lon/lat -> normalised grid coords (u east, v south), 0..1 inside the grid. */
export function lonLatToUV(t: Terrain, lon: number, lat: number): [number, number] {
  const u = (mercX(lon) - t.merc.x0) / (t.merc.x1 - t.merc.x0);
  const v = (t.merc.y1 - mercY(lat)) / (t.merc.y1 - t.merc.y0);
  return [u, v];
}

/** Bilinear elevation (m) at normalised grid coords. */
export function sampleElevation(t: Terrain, u: number, v: number): number {
  const { width: w, height: h } = t.meta;
  const x = Math.min(Math.max(u * w - 0.5, 0), w - 1.001);
  const y = Math.min(Math.max(v * h - 0.5, 0), h - 1.001);
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const fx = x - x0, fy = y - y0;
  const e = t.elevation;
  const a = e[y0 * w + x0], b = e[y0 * w + x0 + 1], c = e[(y0 + 1) * w + x0], d = e[(y0 + 1) * w + x0 + 1];
  return a * (1 - fx) * (1 - fy) + b * fx * (1 - fy) + c * (1 - fx) * fy + d * fx * fy;
}

/** Scene frame: terrain plane centred at origin, X east, Z south, Y up. */
export interface SceneFrame {
  sizeX: number;     // scene units across (east-west)
  sizeZ: number;     // scene units north-south
  unitM: number;     // metres per scene unit
  exag: number;      // vertical exaggeration for land
  seaExag: number;   // vertical exaggeration below sea level
}

export function makeFrame(t: Terrain, unitM: number, exag: number, seaExag = exag): SceneFrame {
  return { sizeX: t.meta.groundWidthM / unitM, sizeZ: t.meta.groundHeightM / unitM, unitM, exag, seaExag };
}

export function elevToY(f: SceneFrame, e: number): number {
  return (e >= 0 ? e * f.exag : e * f.seaExag) / f.unitM;
}

export function lonLatToScene(t: Terrain, f: SceneFrame, lon: number, lat: number, elevM?: number): [number, number, number] {
  const [u, v] = lonLatToUV(t, lon, lat);
  const e = elevM ?? sampleElevation(t, u, v);
  return [(u - 0.5) * f.sizeX, elevToY(f, e), (v - 0.5) * f.sizeZ];
}
