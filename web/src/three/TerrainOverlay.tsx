import { useFrame } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { mercY } from "../lib/terrain";
import { useMap } from "./MapStage";

/* A data layer draped on the map's terrain (flood hazard, forecast rain). The terrain shader has
   two overlay slots; this component feeds one of them and fades it in and out. Because the layer is
   painted by the terrain itself, it follows the relief and hides behind mountains like the ground. */

export interface GeoBox { west: number; east: number; south: number; north: number }

/**
 * A single-channel texture from a lat/lon grid (row 0 = north). The scene is Web Mercator, where
 * distance north is not proportional to latitude, so rows are resampled to even Mercator spacing:
 * the shader can then place the texture with a plain linear box. `at(x, y)` returns 0..255.
 */
export function mercatorTexture(box: GeoBox, width: number, height: number, at: (x: number, y: number) => number,
  opts: { outHeight?: number; smooth?: boolean } = {}): THREE.DataTexture {
  const H = opts.outHeight ?? height;
  const out = new Uint8Array(width * H);
  const y0 = mercY(box.north), y1 = mercY(box.south), R = 6378137;
  for (let j = 0; j < H; j++) {
    const my = y0 + ((j + 0.5) / H) * (y1 - y0);
    const lat = (Math.atan(Math.sinh(my / R)) * 180) / Math.PI;
    const sy = Math.min(height - 1, Math.max(0, Math.floor(((box.north - lat) / (box.north - box.south)) * height)));
    for (let x = 0; x < width; x++) out[j * width + x] = at(x, sy);
  }
  const t = new THREE.DataTexture(out, width, H, THREE.RedFormat, THREE.UnsignedByteType);
  t.magFilter = THREE.LinearFilter;
  t.minFilter = opts.smooth ? THREE.LinearFilter : THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = !opts.smooth;
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  t.needsUpdate = true;
  return t;
}

export function TerrainOverlay({ slot, texture, box, ramp, opacity = 1, edges, dim }: {
  /** A is a filled layer; B is a classed layer drawn as strokes and contours over it */
  slot: "A" | "B"; texture: THREE.Texture | null; box: GeoBox;
  /** four colours, weakest to strongest */
  ramp: [string, string, string, string]; opacity?: number;
  /** slot B: the four class edges, as texture values 0..1 */
  edges?: [number, number, number, number];
  /** how far to mute the ground under the data (0 = leave the map as it is, 1 = dark grey) */
  dim?: number;
}) {
  const { project, terrainUniforms } = useMap();
  const colors = useMemo(() => ramp.map((c) => new THREE.Color(c)), [ramp.join()]); // eslint-disable-line react-hooks/exhaustive-deps
  const corners = useMemo(() => {
    const nw = project(box.west, box.north), se = project(box.east, box.south);
    return new THREE.Vector4(nw.x, nw.z, se.x, se.z);
  }, [project, box.west, box.east, box.south, box.north]);
  const amt = useRef(0);
  useFrame((st, dt) => {
    const u = terrainUniforms.current;
    if (!u) return;
    u.uOvPx.value = st.gl.getPixelRatio();
    if (slot === "B" && edges) u.uOvEdgesB.value.set(...edges);
    if (dim != null) u.uOvDim.value = dim;
    const target = texture ? opacity : 0;
    amt.current += (target - amt.current) * Math.min(1, dt * 5);
    if (texture) u[`uOv${slot}`].value = texture;
    u[`uOvBox${slot}`].value.copy(corners);
    u[`uOvRamp${slot}`].value = colors;
    u[`uOvAmt${slot}`].value = amt.current < 0.002 ? 0 : amt.current;
  });
  useEffect(() => () => { const u = terrainUniforms.current; if (u) u[`uOvAmt${slot}`].value = 0; }, [slot, terrainUniforms]);
  return null;
}
