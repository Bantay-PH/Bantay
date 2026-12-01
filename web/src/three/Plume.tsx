import { useFrame } from "@react-three/fiber";
import { useEffect, useMemo } from "react";
import { IS_PHONE } from "../lib/device";
import * as THREE from "three";

/* A steam or ash plume made of soft, lumpy puffs. Gas leaves the vent in irregular pulses, rises
   and slows, widens as it mixes with air, and leans with the reported wind. Each puff is lit from
   above, so the column reads as a volume instead of a haze. */
const vertex = /* glsl */ `
  attribute float seed;
  attribute float aRand;
  attribute vec3 jitter;
  uniform float uTime;
  uniform float uHeight;
  uniform float uSpeed;
  uniform float uPuff;
  uniform float uSize;
  uniform float uViewH;
  uniform float uMaxPx;
  uniform vec2 uDrift;
  varying float vAlpha;
  varying float vLife;
  varying float vRot;
  void main() {
    float cyc = uTime * uSpeed + seed;
    float life = fract(cyc);
    // when this puff left the vent: everything born together shares its pulse and its sway,
    // so billows travel up the column instead of flickering in place
    float born = (floor(cyc) - seed) / uSpeed;
    float pulse = 0.5 + 0.5 * sin(born * uPuff + 1.7 * sin(born * uPuff * 0.37));
    float rise = pow(life, 0.72) * uHeight;
    float bend = pow(life, 1.55);
    vec3 p = position;
    p.y += rise;
    p.xz += uDrift * bend * uHeight * 1.5;
    p.x += sin(born * 0.9) * 0.10 * uHeight * life;
    p.z += cos(born * 0.72 + 1.3) * 0.10 * uHeight * life;
    float spread = 0.035 * uHeight + life * uHeight * (0.20 + 0.10 * pulse);
    p += jitter * vec3(spread, spread * 0.6, spread);
    float roll = uTime * (0.25 + aRand * 0.35) + seed * 50.0; // each puff slowly turns over
    p.x += cos(roll) * spread * 0.18;
    p.y += sin(roll) * spread * 0.12;
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;
    float world = uSize * (0.05 * uHeight + spread * (0.9 + 0.6 * aRand)); // puff width in scene units
    gl_PointSize = min(world * uViewH * projectionMatrix[1][1] * 0.5 / -mv.z, uMaxPx);
    vAlpha = smoothstep(0.0, 0.05, life) * (1.0 - smoothstep(0.5, 1.0, life)) * (0.55 + 0.45 * pulse);
    vLife = life;
    vRot = seed * 6.2832 + uTime * (aRand - 0.5) * 0.25;
  }
`;

const fragment = /* glsl */ `
  uniform vec3 uColor;
  uniform vec3 uShadow;
  uniform vec3 uBase;
  uniform float uOpacity;
  varying float vAlpha;
  varying float vLife;
  varying float vRot;
  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float noise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
  }
  void main() {
    vec2 c = gl_PointCoord - 0.5;
    float d = length(c);
    if (d > 0.5) discard;
    float cs = cos(vRot), sn = sin(vRot);
    vec2 q = mat2(cs, -sn, sn, cs) * c;
    float n = noise(q * 5.0 + vRot) * 0.6 + noise(q * 11.0 - vRot) * 0.4;
    float body = smoothstep(0.5, 0.12, d + (n - 0.5) * 0.22); // lumpy edge
    float lit = clamp(0.5 - c.y * 1.6 + (n - 0.5) * 0.5, 0.0, 1.0); // top of the puff catches the light
    vec3 col = mix(uShadow, uColor, lit);
    col = mix(uBase, col, smoothstep(0.0, 0.22, vLife)); // fresh from the vent
    gl_FragColor = vec4(col, body * vAlpha * uOpacity);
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
  /** crater glow level (0..3): incandescence lights the base of the plume */
  glow?: number;
}

export function Plume({ position, height, drift, strength, ash, glow = 0 }: Props) {
  const count = IS_PHONE ? 420 : 900;
  const geometry = useMemo(() => {
    const g = new THREE.BufferGeometry();
    const pos = new Float32Array(count * 3);
    const seed = new Float32Array(count);
    const rand = new Float32Array(count);
    const jitter = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      seed[i] = Math.random();
      rand[i] = Math.random();
      const a = Math.random() * Math.PI * 2;
      const r = Math.sqrt(Math.random());
      jitter[i * 3] = Math.cos(a) * r;
      jitter[i * 3 + 1] = (Math.random() - 0.5) * 0.6;
      jitter[i * 3 + 2] = Math.sin(a) * r;
    }
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    g.setAttribute("seed", new THREE.BufferAttribute(seed, 1));
    g.setAttribute("aRand", new THREE.BufferAttribute(rand, 1));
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
          uSpeed: { value: 0.05 },                 // a puff lives about 20 s
          uPuff: { value: 1.8 },                   // a fresh billow every 3 to 4 s
          uSize: { value: 1 + 0.12 * strength },
          uViewH: { value: 800 },
          uMaxPx: { value: (IS_PHONE ? 150 : 230) * Math.min(window.devicePixelRatio, 2) },
          uColor: { value: new THREE.Color(ash ? "#a39a92" : "#f3f1ec") },
          uShadow: { value: new THREE.Color(ash ? "#4a433f" : "#8e959d") },
          uBase: { value: new THREE.Color(glow > 0 ? "#ffb26b" : ash ? "#6b5c53" : "#ffffff") },
          uOpacity: { value: 0.12 + 0.11 * strength },  // weak emission stays wispy; strong builds a solid column
        },
      }),
    [height, drift?.[0], drift?.[1], strength, ash, glow], // eslint-disable-line react-hooks/exhaustive-deps
  );
  useEffect(() => () => mat.dispose(), [mat]);

  useFrame((s) => {
    mat.uniforms.uTime.value = s.clock.elapsedTime;
    mat.uniforms.uViewH.value = s.gl.domElement.height;
  });
  return <points geometry={geometry} material={mat} position={position} renderOrder={4} />;
}
