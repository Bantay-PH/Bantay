import { Line } from "@react-three/drei";
import { useFrame } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import type { AirModel, FirePoint, GasVolcano } from "../lib/air";
import { mercY } from "../lib/terrain";
import { useExag } from "./exag";
import { useMap } from "./MapStage";
import { TerrainOverlay } from "./TerrainOverlay";

/** haze on the map, faint to dense: PM2.5 from 10, 15, 25 and 35 µg/m³ */
export const AIR_FILL: [string, string, string, string] = ["#302a54", "#4d3f8a", "#7558bd", "#a583e6"];
/** strokes over the haze where the air is unhealthy: from 35, 45, 55 and 90 µg/m³ */
export const AIR_HATCH: [string, string, string, string] = ["#e08ad6", "#f58abb", "#ffabd0", "#ffd9ea"];
export const FIRE_COLOR = "#ff5a2a", FIRE_OLD = "#b8502a", VOLCANIC_HEAT = "#ffd98a", GAS_COLOR = "#e9d758";
const FULL = 150; // the stroke texture's 1.0, µg/m³
/** the fill shader's band edges (see terrainMaterial): a value is placed so each PM2.5 edge lands on one */
const BAND = [0.10, 0.33, 0.58, 0.82];

/* The model's squares are 45 km across and stop a little offshore. For the map the grid is padded,
   small gaps are filled, and the field is carried out to sea with a fade so it ends softly. */
function field(g: AirModel["grid"], vals: number[]) {
  const pad = 3, W = g.width + pad * 2, H = g.height + pad * 2;
  let a = new Float32Array(W * H).fill(-1);
  for (let y = 0; y < g.height; y++) for (let x = 0; x < g.width; x++) a[(y + pad) * W + x + pad] = vals[y * g.width + x];
  for (let pass = 0; pass < 3; pass++) {
    const b = a.slice();
    for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
      const i = y * W + x;
      if (a[i] >= 0) continue;
      let sum = 0, n = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const v = a[i + dy * W + dx]; if (v >= 0) { sum += v; n++; } }
      if (n) b[i] = (sum / n) * (n >= 5 ? 1 : 0.85);
    }
    a = b;
  }
  for (let i = 0; i < a.length; i++) if (a[i] < 0) a[i] = 0;
  const box = { west: g.west - pad * g.step, east: g.east + pad * g.step, south: g.south - pad * g.step, north: g.north + pad * g.step };
  return { a, W, H, box };
}

/* Fine-particle haze for one day, painted on the terrain: a violet fill that thickens with the
   amount, and strokes on top where it reaches DENR's unhealthy bands. */
export function AirLayer({ air, day, on }: { air: AirModel; day: number; on: boolean }) {
  const { fill, strokes, box } = useMemo(() => {
    const { a, W, H, box } = field(air.grid, air.grid.mean[day] ?? air.grid.mean[air.today]);
    const k = 10, w = W * k, h = H * k, A = new Uint8Array(w * h), B = new Uint8Array(w * h);
    const E = air.edges;
    const banded = (v: number) => {
      // piecewise: each PM2.5 band edge maps onto the shader's own edge, so the bands are exact
      if (v <= E[0]) return (v / E[0]) * BAND[0];
      for (let i = 1; i < 4; i++) if (v <= E[i]) return BAND[i - 1] + ((v - E[i - 1]) / (E[i] - E[i - 1])) * (BAND[i] - BAND[i - 1]);
      return Math.min(1, BAND[3] + ((v - E[3]) / (E[3] * 2)) * (1 - BAND[3]));
    };
    const y0 = mercY(box.north), y1 = mercY(box.south), R = 6378137;
    for (let j = 0; j < h; j++) {
      // rows evenly spaced in Web Mercator (see mercatorTexture), sampled smoothly from the grid
      const lat = (Math.atan(Math.sinh((y0 + ((j + 0.5) / h) * (y1 - y0)) / R)) * 180) / Math.PI;
      const fy = Math.min(H - 1.001, Math.max(0, ((box.north - lat) / (box.north - box.south)) * H - 0.5));
      const yy = Math.floor(fy), ty = fy - yy;
      for (let i = 0; i < w; i++) {
        const fx = Math.min(W - 1.001, Math.max(0, ((i + 0.5) / w) * W - 0.5));
        const xx = Math.floor(fx), tx = fx - xx, p = yy * W + xx;
        // smoothstep between squares: the 45 km grid reads as soft shapes, not blocks
        const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
        const v = (a[p] * (1 - sx) + a[p + 1] * sx) * (1 - sy) + (a[p + W] * (1 - sx) + a[p + W + 1] * sx) * sy;
        A[j * w + i] = Math.round(banded(v) * 255);
        B[j * w + i] = Math.min(255, Math.round((v / FULL) * 255));
      }
    }
    const tex = (d: Uint8Array) => {
      const t = new THREE.DataTexture(d, w, h, THREE.RedFormat, THREE.UnsignedByteType);
      t.magFilter = t.minFilter = THREE.LinearFilter;
      t.needsUpdate = true;
      return t;
    };
    return { fill: tex(A), strokes: tex(B), box };
  }, [air, day]);
  useEffect(() => () => { fill.dispose(); strokes.dispose(); }, [fill, strokes]);
  const d = air.denr;
  return (
    <>
      <TerrainOverlay slot="A" texture={on ? fill : null} box={box} ramp={AIR_FILL} dim={0.6} opacity={0.78} />
      <TerrainOverlay slot="B" texture={on ? strokes : null} box={box} ramp={AIR_HATCH} dim={0.6} opacity={0.7}
        edges={[d[1] / FULL, d[2] / FULL, d[3] / FULL, d[4] / FULL]} />
    </>
  );
}

const DOT_VERT = /* glsl */ `
  attribute float aSize; attribute float aFresh; attribute vec3 aColor;
  uniform float uPx; uniform float uTime;
  varying vec3 vColor; varying float vFresh;
  void main() {
    vColor = aColor; vFresh = aFresh;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mv;
    float pulse = 1.0 + 0.16 * aFresh * sin(uTime * 2.2 + position.x * 3.1);
    gl_PointSize = aSize * uPx * pulse;
  }`;
const DOT_FRAG = /* glsl */ `
  varying vec3 vColor; varying float vFresh;
  void main() {
    float r = length(gl_PointCoord - 0.5) * 2.0;
    if (r > 1.0) discard;
    float core = 1.0 - smoothstep(0.28, 0.42, r);
    float glow = (1.0 - smoothstep(0.3, 1.0, r)) * 0.55;
    float a = max(core, glow) * mix(0.55, 1.0, vFresh);
    gl_FragColor = vec4(mix(vColor, vec3(1.0, 0.95, 0.85), core * 0.45 * vFresh), a);
  }`;

/* Heat detections as small embers: the last 24 hours bright and gently pulsing, older ones dim.
   Size follows the fire's radiative power. Heat on a volcano is drawn pale, as lava not fire. */
export function FireDots({ points, on }: { points: FirePoint[]; on: boolean }) {
  const { project } = useMap();
  const exag = useExag();
  const group = useRef<THREE.Group>(null);
  const mat = useRef<THREE.ShaderMaterial>(null);
  const geo = useMemo(() => {
    const cut = Date.now() - 24 * 3600e3;
    // oldest first, so the newest are drawn on top
    const sorted = [...points].sort((a, b) => a[2].localeCompare(b[2]));
    const pos = new Float32Array(sorted.length * 3), size = new Float32Array(sorted.length), fresh = new Float32Array(sorted.length), col = new Float32Array(sorted.length * 3);
    const c = new THREE.Color();
    sorted.forEach((p, i) => {
      const q = project(p[1], p[0]);
      pos.set([q.x, (Math.max(q.elev, 0) + 120) / exag.unitM, q.z], i * 3);
      const isFresh = new Date(p[2]).getTime() >= cut;
      fresh[i] = isFresh ? 1 : 0;
      size[i] = (isFresh ? 9 : 6.5) + Math.min(9, Math.sqrt(Math.max(p[3], 0)) * 0.9);
      c.set(p[7] ? VOLCANIC_HEAT : isFresh ? FIRE_COLOR : FIRE_OLD);
      col.set([c.r, c.g, c.b], i * 3);
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    g.setAttribute("aSize", new THREE.BufferAttribute(size, 1));
    g.setAttribute("aFresh", new THREE.BufferAttribute(fresh, 1));
    g.setAttribute("aColor", new THREE.BufferAttribute(col, 3));
    return g;
  }, [points, project, exag.unitM]);
  useEffect(() => () => geo.dispose(), [geo]);
  const uniforms = useMemo(() => ({ uPx: { value: 1 }, uTime: { value: 0 } }), []);
  useFrame((st) => {
    if (group.current) group.current.scale.y = exag.land;
    uniforms.uPx.value = st.gl.getPixelRatio();
    uniforms.uTime.value = st.clock.elapsedTime;
  });
  if (!on || !points.length) return null;
  return (
    <group ref={group}>
      <points geometry={geo} renderOrder={11} frustumCulled={false}>
        <shaderMaterial ref={mat} vertexShader={DOT_VERT} fragmentShader={DOT_FRAG} uniforms={uniforms} transparent depthTest={false} depthWrite={false} />
      </points>
    </group>
  );
}

const WEDGE_VERT = /* glsl */ `
  attribute float aFade; varying float vFade;
  void main() { vFade = aFade; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const WEDGE_FRAG = /* glsl */ `
  uniform vec3 uColor; uniform float uAlpha; varying float vFade;
  void main() { gl_FragColor = vec4(uColor, uAlpha * vFade); }`;

/** a point `km` from a place along a compass bearing */
const offset = (lat: number, lon: number, bearing: number, km: number): [number, number] => {
  const b = (bearing * Math.PI) / 180;
  return [lon + ((km / 111.32) * Math.sin(b)) / Math.cos((lat * Math.PI) / 180), lat + (km / 111.32) * Math.cos(b)];
};

/* Where the wind carries a volcano's gas on one day: a wedge downwind that thins with distance,
   or a ring around the volcano when the air is too calm to have a direction. */
export function GasWedge({ volcano, date, wedgeDeg, wedgeKm, calmKm, strong }: {
  volcano: GasVolcano; date: string; wedgeDeg: number; wedgeKm: number; calmKm: number;
  /** the selected volcano is drawn stronger */
  strong?: boolean;
}) {
  const { project } = useMap();
  const exag = useExag();
  const group = useRef<THREE.Group>(null);
  const day = volcano.days.find((d) => d.date === date) ?? volcano.days[0];
  const { geo, edge } = useMemo(() => {
    const at = (lon: number, lat: number) => { const p = project(lon, lat); return new THREE.Vector3(p.x, (Math.max(p.elev, 0) + 80) / exag.unitM, p.z); };
    const centre = at(volcano.lon, volcano.lat);
    const from = day.calm ? 0 : day.toward - wedgeDeg, to = day.calm ? 360 : day.toward + wedgeDeg, reach = day.calm ? calmKm : wedgeKm;
    const steps = day.calm ? 48 : 20, rings = 6;
    const pos: number[] = [], fade: number[] = [], idx: number[] = [];
    for (let r = 0; r <= rings; r++) {
      for (let s = 0; s <= steps; s++) {
        const b = from + ((to - from) * s) / steps;
        const p = r === 0 ? centre : at(...offset(volcano.lat, volcano.lon, b, (reach * r) / rings));
        pos.push(p.x, p.y, p.z);
        // thins with distance, and toward the sides of the wedge
        const side = day.calm ? 1 : 1 - Math.abs((s / steps) * 2 - 1) ** 2.2 * 0.75;
        fade.push((1 - (r / rings) ** 1.4) * side);
      }
    }
    for (let r = 0; r < rings; r++) for (let s = 0; s < steps; s++) {
      const a = r * (steps + 1) + s, b = a + 1, c = a + steps + 1, d = c + 1;
      idx.push(a, c, b, b, c, d);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute("aFade", new THREE.Float32BufferAttribute(fade, 1));
    g.setIndex(idx);
    const outline: THREE.Vector3[] = [];
    if (!day.calm) outline.push(centre);
    for (let s = 0; s <= steps; s++) outline.push(at(...offset(volcano.lat, volcano.lon, from + ((to - from) * s) / steps, reach)));
    if (!day.calm) outline.push(centre);
    return { geo: g, edge: outline };
  }, [volcano, day, wedgeDeg, wedgeKm, calmKm, project, exag.unitM]);
  useEffect(() => () => geo.dispose(), [geo]);
  const uniforms = useMemo(() => ({ uColor: { value: new THREE.Color(GAS_COLOR) }, uAlpha: { value: 0.3 } }), []);
  useFrame(() => {
    if (group.current) group.current.scale.y = exag.land;
    uniforms.uAlpha.value = strong ? 0.5 : 0.3;
  });
  return (
    <group ref={group}>
      <mesh geometry={geo} renderOrder={9}>
        <shaderMaterial vertexShader={WEDGE_VERT} fragmentShader={WEDGE_FRAG} uniforms={uniforms} transparent depthTest={false} depthWrite={false} side={THREE.DoubleSide} />
      </mesh>
      <Line points={edge} color={GAS_COLOR} lineWidth={strong ? 1.8 : 1.1} transparent opacity={strong ? 0.9 : 0.55} dashed dashSize={0.22} gapSize={0.14} depthTest={false} renderOrder={10} />
    </group>
  );
}
