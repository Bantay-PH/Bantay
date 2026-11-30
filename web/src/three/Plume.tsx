import { useFrame } from "@react-three/fiber";
import { useMemo } from "react";
import * as THREE from "three";

const vertex = /* glsl */ `
  attribute float seed;
  attribute vec3 jitter;
  uniform float uTime;
  uniform float uHeight;
  uniform vec2 uDrift;
  uniform float uSize;
  uniform float uPixelRatio;
  varying float vAlpha;
  varying float vLife;
  void main() {
    float life = fract(uTime * 0.045 + seed);
    vLife = life;
    float rise = pow(life, 0.75) * uHeight;
    float bend = pow(life, 1.6);
    vec3 p = position;
    p.y += rise;
    p.xz += uDrift * bend * uHeight * 1.4;
    float spread = 0.08 + life * uHeight * 0.32;
    p += jitter * spread;
    p.x += sin(uTime * 0.6 + seed * 40.0) * 0.08 * life * uHeight;
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;
    gl_PointSize = uSize * (0.4 + life * 2.4) * uPixelRatio * (40.0 / -mv.z);
    vAlpha = smoothstep(0.0, 0.08, life) * (1.0 - smoothstep(0.55, 1.0, life));
  }
`;

const fragment = /* glsl */ `
  uniform vec3 uColor;
  uniform vec3 uBase;
  uniform float uOpacity;
  varying float vAlpha;
  varying float vLife;
  void main() {
    vec2 c = gl_PointCoord - 0.5;
    float d = length(c);
    if (d > 0.5) discard;
    float soft = smoothstep(0.5, 0.0, d);
    vec3 col = mix(uBase, uColor, smoothstep(0.0, 0.35, vLife));
    gl_FragColor = vec4(col, soft * soft * vAlpha * uOpacity);
    #include <colorspace_fragment>
  }
`;

const COMPASS: Record<string, number> = {
  n: 0, nne: 22.5, ne: 45, ene: 67.5, e: 90, ese: 112.5, se: 135, sse: 157.5,
  s: 180, ssw: 202.5, sw: 225, wsw: 247.5, w: 270, wnw: 292.5, nw: 315, nnw: 337.5,
};
const ABBR: Record<string, string> = {
  north: "n", south: "s", east: "e", west: "w",
  northeast: "ne", northwest: "nw", southeast: "se", southwest: "sw",
};

/** "west-northwest drift" -> unit vector in scene XZ (X east, Z south). */
export function driftVector(text: string | null | undefined): [number, number] | null {
  if (!text) return null;
  const m = text.toLowerCase().match(/([a-z-]*(?:north|south|east|west)[a-z-]*)\s+(?:drift|direction)/);
  if (!m) return null;
  const key = m[1].split("-").map((w) => ABBR[w] ?? "").join("");
  const deg = COMPASS[key];
  if (deg == null) return null;
  const r = (deg * Math.PI) / 180;
  return [Math.sin(r), -Math.cos(r)];
}

interface Props {
  position: [number, number, number];
  height: number;     // scene units
  drift: [number, number] | null;
  strength: number;   // 0..3
  ash?: boolean;
  count?: number;
}

export function Plume({ position, height, drift, strength, ash, count = 1800 }: Props) {
  const geometry = useMemo(() => {
    const g = new THREE.BufferGeometry();
    const pos = new Float32Array(count * 3);
    const seed = new Float32Array(count);
    const jitter = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      seed[i] = Math.random();
      const a = Math.random() * Math.PI * 2;
      const r = Math.sqrt(Math.random());
      jitter[i * 3] = Math.cos(a) * r;
      jitter[i * 3 + 1] = (Math.random() - 0.5) * 0.6;
      jitter[i * 3 + 2] = Math.sin(a) * r;
    }
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    g.setAttribute("seed", new THREE.BufferAttribute(seed, 1));
    g.setAttribute("jitter", new THREE.BufferAttribute(jitter, 3));
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e4);
    return g;
  }, [count]);

  const mat = useMemo(
    () =>
      new THREE.ShaderMaterial({
        vertexShader: vertex,
        fragmentShader: fragment,
        transparent: true,
        depthWrite: false,
        uniforms: {
          uTime: { value: 0 },
          uHeight: { value: height },
          uDrift: { value: new THREE.Vector2(...(drift ?? [0, 0])) },
          uSize: { value: 2.2 },
          uPixelRatio: { value: Math.min(window.devicePixelRatio, 2) },
          uColor: { value: new THREE.Color(ash ? "#8d8178" : "#d9d6d0") },
          uBase: { value: new THREE.Color(ash ? "#5f5047" : "#f3efe9") },
          uOpacity: { value: 0.16 + 0.14 * strength },
        },
      }),
    [height, drift?.[0], drift?.[1], strength, ash], // eslint-disable-line react-hooks/exhaustive-deps
  );

  useFrame((s) => (mat.uniforms.uTime.value = s.clock.elapsedTime));
  return <points geometry={geometry} material={mat} position={position} renderOrder={4} />;
}
