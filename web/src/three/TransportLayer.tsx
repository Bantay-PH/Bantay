import { Line as DreiLine } from "@react-three/drei";
import { useFrame } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { EMBER, NEUTRAL } from "../lib/data";
import { lineColor, type Line, type Station } from "../lib/transport";
import { useExag } from "./exag";
import { useMap } from "./MapStage";

/* Rail lines and the busway as glowing strokes on the terrain (dashed while under construction),
   and their stations as points, coloured by line or by the flood hazard around each. */

export function NetworkLines({ lines, selected, dim }: { lines: Line[]; selected: number | null; dim: boolean }) {
  const { project } = useMap();
  const exag = useExag();
  const g = useRef<THREE.Group>(null);
  const strokes = useMemo(() => lines.flatMap((ln, li) => ln.paths.filter((p) => p.length > 1).map((p) => ({
    li, color: lineColor(ln), dashed: ln.status === "construction",
    pts: p.map(([lat, lon]) => { const q = project(lon, lat); return new THREE.Vector3(q.x, (Math.max(q.elev, 0) + 50) / exag.unitM, q.z); }),
  }))), [lines, project, exag.unitM]);
  useFrame(() => { if (g.current) g.current.scale.y = exag.land; });
  return (
    <group ref={g}>
      {strokes.map((s, i) => {
        const on = selected == null || selected === s.li;
        const a = (on ? 1 : 0.28) * (dim ? 0.6 : 1);
        return (
          <group key={i}>
            <DreiLine points={s.pts} color={s.color} lineWidth={selected === s.li ? 9 : 6} transparent opacity={(s.dashed ? 0.1 : 0.18) * a} depthTest={false} renderOrder={8} />
            <DreiLine points={s.pts} color={s.color} lineWidth={selected === s.li ? 3.2 : s.dashed ? 2.4 : 2} transparent opacity={0.95 * a}
              dashed={s.dashed} dashSize={0.06} gapSize={0.05} depthTest={false} renderOrder={9} />
          </group>
        );
      })}
    </group>
  );
}

const VERT = /* glsl */ `
  attribute float aSize; attribute vec3 aColor; attribute float aRing;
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
    if (vRing > 0.5) { gl_FragColor = vec4(1.0, 1.0, 1.0, smoothstep(0.62, 0.74, r) * (1.0 - smoothstep(0.86, 1.0, r))); return; }
    float edge = smoothstep(0.62, 0.78, r);
    vec3 c = mix(vColor, vec3(0.03, 0.04, 0.05), edge * 0.9);
    gl_FragColor = vec4(c, 1.0 - smoothstep(0.9, 1.0, r));
  }`;

export type StationColor = "line" | "flood";
const floodColor = (l: number | null) => (l == null ? "#3c434a" : l <= 0 ? NEUTRAL : EMBER[Math.min(4, l)]);

export function StationDots({ stations, lines, colorBy, selected }: { stations: Station[]; lines: Line[]; colorBy: StationColor; selected: Station | null }) {
  const { project } = useMap();
  const exag = useExag();
  const group = useRef<THREE.Group>(null);
  const geo = useMemo(() => {
    const list = selected ? [...stations, selected] : stations;
    const pos = new Float32Array(list.length * 3), sz = new Float32Array(list.length), col = new Float32Array(list.length * 3), ring = new Float32Array(list.length);
    const c = new THREE.Color();
    list.forEach((s, i) => {
      const q = project(s.lon, s.lat);
      pos.set([q.x, (Math.max(q.elev, 0) + 60) / exag.unitM, q.z], i * 3);
      const isSel = selected && i === list.length - 1;
      sz[i] = isSel ? 24 : s.lines.length > 1 ? 10 : 8;
      ring[i] = isSel ? 1 : 0;
      c.set(colorBy === "flood" ? floodColor(s.flood) : lineColor(lines[s.lines[0]]));
      col.set([c.r, c.g, c.b], i * 3);
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    g.setAttribute("aSize", new THREE.BufferAttribute(sz, 1));
    g.setAttribute("aColor", new THREE.BufferAttribute(col, 3));
    g.setAttribute("aRing", new THREE.BufferAttribute(ring, 1));
    return g;
  }, [stations, lines, colorBy, selected, project, exag.unitM]);
  useEffect(() => () => geo.dispose(), [geo]);
  const uniforms = useMemo(() => ({ uPx: { value: 1 } }), []);
  useFrame((st) => {
    if (group.current) group.current.scale.y = exag.land;
    uniforms.uPx.value = st.gl.getPixelRatio();
  });
  return (
    <group ref={group}>
      <points geometry={geo} renderOrder={12} frustumCulled={false}>
        <shaderMaterial vertexShader={VERT} fragmentShader={FRAG} uniforms={uniforms} transparent depthTest={false} depthWrite={false} />
      </points>
    </group>
  );
}
