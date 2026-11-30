import { useFrame } from "@react-three/fiber";
import { useMemo, useRef } from "react";
import * as THREE from "three";

/* Ground reticle for the area lookup: crosshair, analysis-radius rings, a single
   lock-on pulse and a slow radar sweep. Sizes are in scene units (1 = 10 km). */

const sweepVert = /* glsl */ `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`;
const sweepFrag = /* glsl */ `
  uniform float uTime; uniform float uOpacity; uniform vec3 uColor;
  varying vec2 vUv;
  void main(){
    vec2 p = vUv - 0.5; float r = length(p) * 2.0; if (r > 1.0) discard;
    float ang = atan(p.y, p.x);
    float sweep = mod(ang - uTime * 0.9, 6.2831853) / 6.2831853;   // 0 at the leading edge
    float trail = pow(1.0 - sweep, 6.0);
    float grid = smoothstep(0.012, 0.0, abs(fract(r * 4.0) - 0.5) - 0.48);
    float a = (trail * 0.35 + grid * 0.12) * (1.0 - smoothstep(0.85, 1.0, r)) * uOpacity;
    gl_FragColor = vec4(uColor, a);
    #include <colorspace_fragment>
  }
`;

export function TargetMarker({ x, z, y = 0.06, locked, color = "#a9d6c8" }: { x: number; z: number; y?: number; locked: boolean; color?: string }) {
  const pulse = useRef<THREE.Mesh>(null);
  const pulseT = useRef(-1);
  const group = useRef<THREE.Group>(null);
  const sweep = useMemo(() => new THREE.ShaderMaterial({
    vertexShader: sweepVert, fragmentShader: sweepFrag, transparent: true, depthTest: false, depthWrite: false,
    uniforms: { uTime: { value: 0 }, uOpacity: { value: 0 }, uColor: { value: new THREE.Color(color) } },
  }), [color]);

  useFrame((s, dt) => {
    sweep.uniforms.uTime.value = s.clock.elapsedTime;
    sweep.uniforms.uOpacity.value += ((locked ? 1 : 0.4) - sweep.uniforms.uOpacity.value) * Math.min(1, dt * 3);
    if (locked && pulseT.current < 0) pulseT.current = 0;
    if (!locked) pulseT.current = -1;
    if (pulse.current) {
      if (pulseT.current >= 0 && pulseT.current < 1) {
        pulseT.current = Math.min(1, pulseT.current + dt / 1.4);
        const k = 1 - (1 - pulseT.current) ** 3;
        pulse.current.scale.setScalar(0.2 + k * 4.8);
        (pulse.current.material as THREE.MeshBasicMaterial).opacity = (1 - pulseT.current) * 0.8;
      } else (pulse.current.material as THREE.MeshBasicMaterial).opacity = 0;
    }
  });

  const ring = (r: number, w: number, o: number) => (
    <mesh rotation-x={-Math.PI / 2} renderOrder={7}>
      <ringGeometry args={[r - w, r, 128]} />
      <meshBasicMaterial color={color} transparent opacity={o} depthTest={false} depthWrite={false} />
    </mesh>
  );
  const tick = (ang: number) => {
    const r0 = 0.06, r1 = 0.16;
    const g = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(Math.cos(ang) * r0, 0, Math.sin(ang) * r0), new THREE.Vector3(Math.cos(ang) * r1, 0, Math.sin(ang) * r1)]);
    return (
      <lineSegments key={ang} geometry={g} renderOrder={8}>
        <lineBasicMaterial color={color} transparent opacity={0.95} depthTest={false} />
      </lineSegments>
    );
  };

  return (
    <group ref={group} position={[x, y, z]}>
      <mesh rotation-x={-Math.PI / 2} material={sweep} renderOrder={6}>
        <planeGeometry args={[0.6, 0.6]} />
      </mesh>
      {ring(0.1, 0.004, 0.9)}{/* 1 km */}
      {ring(0.2, 0.003, 0.55)}{/* 2 km: terrain & landslide window */}
      {ring(2.5, 0.01, 0.25)}{/* 25 km: recorded landslides */}
      {ring(10, 0.03, 0.18)}{/* 100 km: typhoon passes */}
      {[0, Math.PI / 2, Math.PI, Math.PI * 1.5].map(tick)}
      <mesh ref={pulse} rotation-x={-Math.PI / 2} renderOrder={7}>
        <ringGeometry args={[0.09, 0.1, 96]} />
        <meshBasicMaterial color={color} transparent opacity={0} depthTest={false} depthWrite={false} />
      </mesh>
    </group>
  );
}
