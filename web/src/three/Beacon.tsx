import { useFrame } from "@react-three/fiber";
import { useMemo, useRef } from "react";
import * as THREE from "three";

/* A glowing vertical beam + pulsing ground ring marking a volcano. Height and
   brightness encode the risk index; colour is the ember step for its band. */

const beamVertex = /* glsl */ `
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
`;
const beamFragment = /* glsl */ `
  uniform vec3 uColor;
  uniform float uIntensity;
  uniform float uTime;
  varying vec2 vUv;
  void main() {
    float fade = pow(1.0 - vUv.y, 1.6);
    float core = 1.0 - abs(vUv.x - 0.5) * 2.0;
    float flicker = 0.9 + 0.1 * sin(uTime * 3.0 + vUv.y * 12.0);
    float a = fade * (0.35 + 0.65 * core) * uIntensity * flicker;
    gl_FragColor = vec4(uColor * (1.0 + core * 1.5), a);
    #include <colorspace_fragment>
  }
`;

const ringFragment = /* glsl */ `
  uniform vec3 uColor;
  uniform float uIntensity;
  uniform float uTime;
  uniform float uPulse;
  varying vec2 vUv;
  void main() {
    vec2 p = vUv - 0.5;
    float r = length(p) * 2.0;
    float phase = fract(uTime * uPulse);
    float wave = smoothstep(0.08, 0.0, abs(r - phase)) * (1.0 - phase);
    float dot = smoothstep(0.16, 0.08, r);
    float a = (wave * 0.9 + dot) * uIntensity;
    if (r > 1.0) discard;
    gl_FragColor = vec4(uColor * (1.0 + dot * 2.0), a);
    #include <colorspace_fragment>
  }
`;

interface Props {
  position: [number, number, number];
  color: string;
  height: number;
  width: number;
  intensity: number; // 0..1
  highlighted?: boolean;
  dimmed?: boolean;
  /** ground-ring pulses per second (default 0.45) */
  pulse?: number;
  onPointerOver?: () => void;
  onPointerOut?: () => void;
  onClick?: () => void;
}

export function Beacon({ position, color, height, width, intensity, highlighted, dimmed, pulse = 0.45, onPointerOver, onPointerOut, onClick }: Props) {
  const beamMat = useMemo(
    () =>
      new THREE.ShaderMaterial({
        vertexShader: beamVertex,
        fragmentShader: beamFragment,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        uniforms: { uColor: { value: new THREE.Color(color) }, uIntensity: { value: intensity }, uTime: { value: 0 } },
      }),
    [color], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const ringMat = useMemo(
    () =>
      new THREE.ShaderMaterial({
        vertexShader: beamVertex,
        fragmentShader: ringFragment,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        uniforms: { uColor: { value: new THREE.Color(color) }, uIntensity: { value: intensity }, uTime: { value: 0 }, uPulse: { value: pulse } },
      }),
    [color], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const group = useRef<THREE.Group>(null);
  const seed = useMemo(() => Math.random() * 10, []);

  useFrame((s, dt) => {
    const target = dimmed ? 0.18 : highlighted ? Math.min(1.4, intensity * 1.6 + 0.3) : intensity;
    ringMat.uniforms.uPulse.value = pulse;
    for (const m of [beamMat, ringMat]) {
      m.uniforms.uTime.value = s.clock.elapsedTime + seed;
      m.uniforms.uIntensity.value += (target - m.uniforms.uIntensity.value) * Math.min(1, dt * 6);
    }
    if (group.current) {
      const sc = highlighted ? 1.25 : 1;
      group.current.scale.x += (sc - group.current.scale.x) * Math.min(1, dt * 6);
      group.current.scale.z = group.current.scale.x;
    }
  });

  return (
    <group ref={group} position={position}>
      {/* two crossed planes read as a volumetric beam from any angle */}
      {[0, Math.PI / 2].map((r) => (
        <mesh key={r} rotation-y={r} position-y={height / 2} material={beamMat} renderOrder={3}>
          <planeGeometry args={[width, height]} />
        </mesh>
      ))}
      <mesh rotation-x={-Math.PI / 2} position-y={0.02} material={ringMat} renderOrder={3}>
        <planeGeometry args={[width * 9, width * 9]} />
      </mesh>
      {/* generous invisible hit target */}
      <mesh
        position-y={height * 0.35}
        onPointerOver={(e) => (e.stopPropagation(), onPointerOver?.())}
        onPointerOut={() => onPointerOut?.()}
        onClick={(e) => (e.stopPropagation(), onClick?.())}
      >
        <cylinderGeometry args={[width * 2.2, width * 2.2, height * 0.9, 8]} />
        <meshBasicMaterial transparent opacity={0} depthWrite={false} />
      </mesh>
    </group>
  );
}
