import { useEffect, useMemo } from "react";
import * as THREE from "three";
import type { FloodWatch } from "../lib/hazards";
import { mercY } from "../lib/terrain";
import { TerrainOverlay } from "./TerrainOverlay";

/** rain class colours: below 30 mm, moderate (30), heavy (50), intense (100), torrential (200) */
export const RAIN_TINT = ["#56647a", "#5f86c2", "#3f8cff", "#86c8ff", "#eef7ff"];
const RAIN_RAMP = RAIN_TINT.slice(1) as [string, string, string, string];
const FULL_MM = 250; // the texture's 1.0

/* The watch's rain grid has values only near towns. For the map it is padded, gaps between towns
   are filled, and the field is carried a little way out to sea with a fade, so the layer ends
   softly offshore instead of being cut at the last town. Offshore values are for drawing only. */
function field(g: FloodWatch["grid"]) {
  const pad = 6, W = g.width + pad * 2, H = g.height + pad * 2;
  let a = new Float32Array(W * H).fill(-1);
  for (let y = 0; y < g.height; y++) for (let x = 0; x < g.width; x++) a[(y + pad) * W + x + pad] = g.wettest[y * g.width + x];
  for (let pass = 0; pass < 4; pass++) {
    const b = a.slice();
    for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
      const i = y * W + x;
      if (a[i] >= 0) continue;
      let sum = 0, n = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const v = a[i + dy * W + dx]; if (v >= 0) { sum += v; n++; } }
      if (n) b[i] = (sum / n) * (n >= 5 ? 1 : 0.8); // enclosed gap: plain average; open water: fade
    }
    a = b;
  }
  for (let i = 0; i < a.length; i++) if (a[i] < 0) a[i] = 0;
  for (let pass = 0; pass < 2; pass++) { // soften the cell edges
    const b = a.slice();
    for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
      const i = y * W + x;
      b[i] = (a[i] * 4 + (a[i - 1] + a[i + 1] + a[i - W] + a[i + W]) * 2 + a[i - W - 1] + a[i - W + 1] + a[i + W - 1] + a[i + W + 1]) / 16;
    }
    a = b;
  }
  const box = { west: g.west - pad * g.step, east: g.east + pad * g.step, south: g.south - pad * g.step, north: g.north + pad * g.step };
  return { a, W, H, box };
}

/* Rain already fallen or forecast (each town's wettest day), drawn as strokes and contours on the terrain. */
export function RainLayer({ watch, on, from = "moderate", dim }: {
  watch: FloodWatch; on: boolean;
  /** the lowest class drawn: every tier from 30 mm, or only heavy rain (50 mm) and up */
  from?: "moderate" | "heavy"; dim?: number;
}) {
  const { tex, box } = useMemo(() => {
    const { a, W, H, box } = field(watch.grid);
    const k = 4, w = W * k, h = H * k, out = new Uint8Array(w * h);
    const y0 = mercY(box.north), y1 = mercY(box.south), R = 6378137;
    for (let j = 0; j < h; j++) {
      // rows are evenly spaced in Web Mercator (see mercatorTexture), sampled smoothly from the grid
      const lat = (Math.atan(Math.sinh((y0 + ((j + 0.5) / h) * (y1 - y0)) / R)) * 180) / Math.PI;
      const fy = Math.min(H - 1.001, Math.max(0, ((box.north - lat) / (box.north - box.south)) * H - 0.5));
      const yy = Math.floor(fy), ty = fy - yy;
      for (let i = 0; i < w; i++) {
        const fx = Math.min(W - 1.001, Math.max(0, ((i + 0.5) / w) * W - 0.5));
        const xx = Math.floor(fx), tx = fx - xx, p = yy * W + xx;
        const v = (a[p] * (1 - tx) + a[p + 1] * tx) * (1 - ty) + (a[p + W] * (1 - tx) + a[p + W + 1] * tx) * ty;
        out[j * w + i] = Math.min(255, (v / FULL_MM) * 255);
      }
    }
    const t = new THREE.DataTexture(out, w, h, THREE.RedFormat, THREE.UnsignedByteType);
    t.magFilter = t.minFilter = THREE.LinearFilter;
    t.needsUpdate = true;
    return { tex: t, box };
  }, [watch]);
  useEffect(() => () => tex.dispose(), [tex]);
  const mm = watch.classes;
  if (from === "heavy") {
    return <TerrainOverlay slot="B" texture={on ? tex : null} box={box} dim={dim}
      ramp={[RAIN_TINT[2], RAIN_TINT[3], RAIN_TINT[4], RAIN_TINT[4]]} edges={[mm[0] / FULL_MM, mm[1] / FULL_MM, mm[2] / FULL_MM, 2]} />;
  }
  return <TerrainOverlay slot="B" texture={on ? tex : null} box={box} ramp={RAIN_RAMP} dim={dim}
    edges={[(watch.watchMm ?? 30) / FULL_MM, mm[0] / FULL_MM, mm[1] / FULL_MM, mm[2] / FULL_MM]} />;
}
