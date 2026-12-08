import { useFrame } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { EMBER, NEUTRAL } from "../lib/data";
import { KIND_COLOR, type Facility } from "../lib/health";
import { useExag } from "./exag";
import { useMap } from "./MapStage";

/* Health facilities as points of light. Hospitals are largest (by level), small facilities faint.
   A facility placed only at its town's centre is drawn as a hollow ring, so it never reads as a
   real position. Coloured by type, or by the flood hazard around each. */

const VERT = /* glsl */ `
  attribute float aSize; attribute float aRing; attribute vec3 aColor;
  uniform float uPx;
  varying vec3 vColor; varying float vRing;
  void main() {
    vColor = aColor; vRing = aRing;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = aSize * uPx;
  }`;
const FRAG = /* glsl */ `
  varying vec3 vColor; varying float vRing;
  void main() {
    float r = length(gl_PointCoord - 0.5) * 2.0;
    if (r > 1.0) discard;
    float a;
    if (vRing > 0.5) a = smoothstep(0.55, 0.7, r) * (1.0 - smoothstep(0.85, 1.0, r)) * 0.9;
    else a = max(1.0 - smoothstep(0.42, 0.62, r), (1.0 - smoothstep(0.5, 1.0, r)) * 0.35);
    gl_FragColor = vec4(vColor, a);
  }`;

export type ColorBy = "type" | "flood";
const floodColor = (l: number | null) => (l == null ? "#3c434a" : l <= 0 ? NEUTRAL : EMBER[Math.min(4, l)]);

function size(f: Facility): number {
  if (f.kind === "hospital") return f.level === 3 ? 11 : f.level === 2 ? 8.5 : 6.5;
  if (f.kind === "infirmary") return 5.5;
  if (f.kind === "health_centre") return 4.5;
  return 3.5;
}

export function FacilityDots({ items, colorBy, selected }: { items: Facility[]; colorBy: ColorBy; selected: Facility | null }) {
  const { project } = useMap();
  const exag = useExag();
  const group = useRef<THREE.Group>(null);
  const geo = useMemo(() => {
    // small facilities first, so hospitals draw on top
    const sorted = [...items].sort((a, b) => size(a) - size(b));
    const pos = new Float32Array(sorted.length * 3), sz = new Float32Array(sorted.length), ring = new Float32Array(sorted.length), col = new Float32Array(sorted.length * 3);
    const c = new THREE.Color();
    sorted.forEach((f, i) => {
      const q = project(f.lon, f.lat);
      pos.set([q.x, (Math.max(q.elev, 0) + 60) / exag.unitM, q.z], i * 3);
      sz[i] = size(f);
      ring[i] = f.approx ? 1 : 0;
      c.set(colorBy === "flood" ? floodColor(f.flood) : KIND_COLOR[f.kind]);
      col.set([c.r, c.g, c.b], i * 3);
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    g.setAttribute("aSize", new THREE.BufferAttribute(sz, 1));
    g.setAttribute("aRing", new THREE.BufferAttribute(ring, 1));
    g.setAttribute("aColor", new THREE.BufferAttribute(col, 3));
    return g;
  }, [items, colorBy, project, exag.unitM]);
  useEffect(() => () => geo.dispose(), [geo]);

  // the selected facility: a larger bright ring around it
  const selGeo = useMemo(() => {
    if (!selected) return null;
    const q = project(selected.lon, selected.lat);
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(new Float32Array([q.x, (Math.max(q.elev, 0) + 60) / exag.unitM, q.z]), 3));
    g.setAttribute("aSize", new THREE.BufferAttribute(new Float32Array([26]), 1));
    g.setAttribute("aRing", new THREE.BufferAttribute(new Float32Array([1]), 1));
    const c = new THREE.Color("#ffffff");
    g.setAttribute("aColor", new THREE.BufferAttribute(new Float32Array([c.r, c.g, c.b]), 3));
    return g;
  }, [selected, project, exag.unitM]);
  useEffect(() => () => selGeo?.dispose(), [selGeo]);

  const uniforms = useMemo(() => ({ uPx: { value: 1 } }), []);
  useFrame((st) => {
    if (group.current) group.current.scale.y = exag.land;
    uniforms.uPx.value = st.gl.getPixelRatio();
  });
  return (
    <group ref={group}>
      <points geometry={geo} renderOrder={11} frustumCulled={false}>
        <shaderMaterial vertexShader={VERT} fragmentShader={FRAG} uniforms={uniforms} transparent depthTest={false} depthWrite={false} />
      </points>
      {selGeo && (
        <points geometry={selGeo} renderOrder={12} frustumCulled={false}>
          <shaderMaterial vertexShader={VERT} fragmentShader={FRAG} uniforms={uniforms} transparent depthTest={false} depthWrite={false} />
        </points>
      )}
    </group>
  );
}
