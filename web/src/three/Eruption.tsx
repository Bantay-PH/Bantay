import { useFrame } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { IS_PHONE } from "../lib/device";
import { elevToY, sampleElevation, type SceneFrame, type Terrain } from "../lib/terrain";

/* Signs of an eruption in progress, each driven by what the bulletin reports:
   crater glow (its rated strength) and rockfalls (the daily count). */

let haloTex: THREE.CanvasTexture | null = null;
function halo(): THREE.CanvasTexture {
  if (haloTex) return haloTex;
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d")!;
  const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, "rgba(255,236,200,1)");
  grad.addColorStop(0.14, "rgba(255,176,90,0.7)");
  grad.addColorStop(0.36, "rgba(255,120,40,0.2)");
  grad.addColorStop(0.7, "rgba(255,90,20,0.05)");
  grad.addColorStop(1, "rgba(255,80,10,0)");
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  haloTex = new THREE.CanvasTexture(c);
  return haloTex;
}

/** Incandescence at the summit: a hot core and a halo that wavers like firelight, never on a beat. */
export function CraterGlow({ position, level }: { position: [number, number, number]; level: number }) {
  const sprite = useRef<THREE.Sprite>(null);
  const core = useRef<THREE.MeshBasicMaterial>(null);
  const size = 0.4 + level * 0.2; // scene units (km): faint 0.6, fair 0.8, intense 1.0
  useFrame((s) => {
    const t = s.clock.elapsedTime;
    const f = 0.5 + 0.5 * (Math.sin(t * 7.3) * 0.45 + Math.sin(t * 13.1 + 1.7) * 0.3 + Math.sin(t * 3.1 + 0.4) * 0.25);
    if (sprite.current) {
      (sprite.current.material as THREE.SpriteMaterial).opacity = (0.3 + 0.1 * level) * (0.7 + 0.3 * f);
      sprite.current.scale.setScalar(size * (0.94 + 0.1 * f));
    }
    core.current?.color.setRGB(2.4 + f, 0.85 + 0.35 * f, 0.25);
  });
  return (
    <group position={position}>
      <sprite ref={sprite} scale={size} renderOrder={5}>
        <spriteMaterial map={halo()} blending={THREE.AdditiveBlending} depthWrite={false} transparent toneMapped={false} />
      </sprite>
      <mesh>
        <sphereGeometry args={[0.03 + level * 0.012, 16, 12]} />
        <meshBasicMaterial ref={core} color={[2.6, 0.9, 0.25]} toneMapped={false} />
      </mesh>
    </group>
  );
}

const rockVertex = /* glsl */ `
  attribute float aHeat;
  uniform float uPx;
  varying float vHeat;
  void main() {
    vHeat = aHeat;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mv;
    gl_PointSize = aHeat > 0.0 ? uPx * (0.6 + 0.8 * aHeat) : 0.0;
  }
`;
const rockFragment = /* glsl */ `
  uniform float uHot;
  varying float vHeat;
  void main() {
    float d = length(gl_PointCoord - 0.5);
    if (d > 0.5 || vHeat <= 0.0) discard;
    float soft = smoothstep(0.5, 0.1, d);
    // glowing rock cools from yellow-white through orange to dull red; cold rock is a puff of dust
    vec3 hot = mix(vec3(0.6, 0.1, 0.03), vec3(1.9, 0.72, 0.16), vHeat * vHeat);
    vec3 dust = vec3(0.62, 0.58, 0.54);
    gl_FragColor = vec4(mix(dust, hot, uHot), soft * mix(0.5 * vHeat, min(1.0, 0.25 + vHeat), uHot));
    #include <colorspace_fragment>
  }
`;

const PIECES = 6; // fragments per fall

/**
 * Rockfalls from the summit: clusters of fragments tumbling down the real slope (steepest descent
 * on the terrain), slowing and cooling as they go. `perDay` is the bulletin's rockfall count; more
 * events means more falls in view at once and shorter pauses between them. `hot`: glowing rock
 * (crater glow or an eruption in progress), otherwise grey dust.
 */
export function Rockfalls({ terrain, frame, summit, perDay, hot }: {
  terrain: Terrain; frame: SceneFrame; summit: [number, number, number]; perDay: number; hot: boolean;
}) {
  const [sx, , sz] = summit;
  // chutes: downhill paths starting around the crater rim
  const paths = useMemo(() => {
    const K = 10, STEP = 0.04, N = 36; // 40 m steps, up to 1.4 km
    const elev = (x: number, z: number) => sampleElevation(terrain, x / frame.sizeX + 0.5, z / frame.sizeZ + 0.5);
    const out: Float32Array[] = [];
    for (let k = 0; k < K; k++) {
      const a = (k / K) * Math.PI * 2 + 0.3;
      let x = sx + Math.cos(a) * 0.09, z = sz + Math.sin(a) * 0.09;
      const pts: number[] = [];
      for (let i = 0; i < N; i++) {
        const h = elev(x, z);
        pts.push(x, elevToY(frame, h) + 0.012, z);
        const e = 0.03;
        const gx = elev(x + e, z) - elev(x - e, z), gz = elev(x, z + e) - elev(x, z - e);
        const g = Math.hypot(gx, gz);
        if (g < 0.5) break; // flat ground: the fall stops
        x -= (gx / g) * STEP;
        z -= (gz / g) * STEP;
      }
      if (pts.length >= 8 * 3) out.push(new Float32Array(pts));
    }
    return out;
  }, [terrain, frame, sx, sz]);

  // a stylised pace, not real time: 2 a day shows one fall about every half minute, 20 a day keeps a few going
  const falls = Math.max(1, Math.min(IS_PHONE ? 4 : 6, Math.round(perDay / 4)));
  const gap = Math.max(4, Math.min(26, 80 / Math.max(perDay, 1))); // seconds of quiet between falls in a chute
  const plan = useMemo(() => Array.from({ length: falls }, (_, i) => ({
    path: (i * 3 + 1) % Math.max(paths.length, 1), dur: 5 + Math.random() * 3, offset: Math.random() * 30,
    lag: Array.from({ length: PIECES }, () => Math.random() ** 2 * 0.2), side: Array.from({ length: PIECES }, () => (Math.random() - 0.5) * 0.03),
  })), [falls, paths.length]);

  const geometry = useMemo(() => {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(falls * PIECES * 3), 3));
    g.setAttribute("aHeat", new THREE.BufferAttribute(new Float32Array(falls * PIECES), 1));
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(sx, summit[1], sz), 4);
    return g;
  }, [falls, sx, sz, summit]);
  const mat = useMemo(() => new THREE.ShaderMaterial({
    vertexShader: rockVertex, fragmentShader: rockFragment, transparent: true, depthWrite: false,
    blending: hot ? THREE.AdditiveBlending : THREE.NormalBlending,
    uniforms: { uHot: { value: hot ? 1 : 0 }, uPx: { value: 4 } },
  }), [hot]);
  useEffect(() => () => { geometry.dispose(); mat.dispose(); }, [geometry, mat]);

  useFrame((s) => {
    if (!paths.length) return;
    const t = s.clock.elapsedTime;
    const pos = geometry.getAttribute("position") as THREE.BufferAttribute;
    const heat = geometry.getAttribute("aHeat") as THREE.BufferAttribute;
    mat.uniforms.uPx.value = (IS_PHONE ? 2.6 : 3.2) * s.viewport.dpr;
    plan.forEach((f, i) => {
      const p = paths[f.path], n = p.length / 3;
      const phase = (t + f.offset) % (f.dur + gap);
      for (let j = 0; j < PIECES; j++) {
        const k = i * PIECES + j;
        const prog = phase / f.dur - f.lag[j];
        if (prog <= 0 || prog >= 1) { heat.setX(k, 0); continue; }
        // quick off the rim, slowing as the slope eases
        const at = (1 - (1 - prog) * (1 - prog)) * (n - 1);
        const a = Math.min(n - 2, Math.floor(at)), w = at - a;
        const x = p[a * 3] + (p[a * 3 + 3] - p[a * 3]) * w, y = p[a * 3 + 1] + (p[a * 3 + 4] - p[a * 3 + 1]) * w, z = p[a * 3 + 2] + (p[a * 3 + 5] - p[a * 3 + 2]) * w;
        const hop = Math.abs(Math.sin(prog * 38 + j * 1.7)) * 0.02 * (1 - prog); // bouncing, less as it slows
        pos.setXYZ(k, x + f.side[j] * prog * 4, y + hop, z + f.side[(j + 3) % PIECES] * prog * 4);
        heat.setX(k, Math.min(1, prog * 12) * (1 - prog) ** 1.4);
      }
    });
    pos.needsUpdate = true;
    heat.needsUpdate = true;
  });

  return <points geometry={geometry} material={mat} renderOrder={6} />;
}
