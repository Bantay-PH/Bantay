import { useMemo } from "react";
import * as THREE from "three";

const vertex = /* glsl */ `
  varying vec3 vWorld;
  varying vec2 vUv;
  void main() {
    vUv = uv;
    vec4 w = modelMatrix * vec4(position, 1.0);
    vWorld = w.xyz;
    gl_Position = projectionMatrix * viewMatrix * w;
  }
`;

const fragment = /* glsl */ `
  // Calm sea: no animated noise or sun glints (they shimmer at map distance),
  // just a steady fresnel sheen so grazing views read as water.
  uniform vec3 uColor;
  uniform vec3 uFogColor;
  uniform float uFogNear;
  uniform float uFogFar;
  uniform float uOpacity;
  uniform float uEdgeFade;
  varying vec3 vWorld;
  varying vec2 vUv;

  void main() {
    vec3 v = normalize(cameraPosition - vWorld);
    float fres = pow(1.0 - max(v.y, 0.0), 5.0);
    vec3 col = uColor + vec3(0.10, 0.16, 0.22) * fres;
    float alpha = uOpacity + fres * 0.25;
    float dist = length(cameraPosition - vWorld);
    float fog = smoothstep(uFogNear, uFogFar, dist);
    col = mix(col, uFogColor, fog);
    alpha = mix(alpha, 1.0, fog);
    if (uEdgeFade > 0.0) {
      float edge = min(min(vUv.x, 1.0 - vUv.x), min(vUv.y, 1.0 - vUv.y));
      alpha *= smoothstep(0.0, uEdgeFade, edge);
    }
    gl_FragColor = vec4(col, alpha);
    #include <colorspace_fragment>
  }
`;

interface Props {
  y: number;
  sizeX: number;
  sizeZ: number;
  fogNear: number;
  fogFar: number;
  scale?: number;
  opacity?: number;
  color?: string;
  edgeFade?: number;
}

export function Water({ y, sizeX, sizeZ, fogNear, fogFar, scale = 1, opacity = 0.28, color = "#0a2235", edgeFade = 0 }: Props) {
  const mat = useMemo(
    () =>
      new THREE.ShaderMaterial({
        vertexShader: vertex,
        fragmentShader: fragment,
        transparent: true,
        depthWrite: false,
        uniforms: {
          uTime: { value: 0 },
          uColor: { value: new THREE.Color(color) },
          uFogColor: { value: new THREE.Color("#07080a") },
          uFogNear: { value: fogNear },
          uFogFar: { value: fogFar },
          uScale: { value: scale },
          uOpacity: { value: opacity },
          uEdgeFade: { value: edgeFade },
        },
      }),
    [color, fogNear, fogFar, scale, opacity, edgeFade],
  );
  return (
    <mesh position={[0, y, 0]} rotation-x={-Math.PI / 2} material={mat} renderOrder={1}>
      <planeGeometry args={[sizeX, sizeZ]} />
    </mesh>
  );
}
