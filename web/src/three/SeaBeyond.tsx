import { useFrame } from "@react-three/fiber";
import { useEffect, useMemo } from "react";
import * as THREE from "three";
import type { SceneFrame } from "../lib/terrain";
import { SEA_BEYOND } from "./seaEdge";

/* The sea beyond the map's satellite tile, at sea level out to the horizon. It draws nothing over the tile
   itself, continues the tile's latitude and longitude grid, and fades into the night like the terrain does.
   Grid spacing and fog follow the terrain's own uniforms every frame, so the two always match at the seam.
   Static: nothing in it moves or changes colour on its own, so it cannot flicker. */

const vertex = /* glsl */ `
  varying vec3 vWorld;
  void main() {
    vec4 w = modelMatrix * vec4(position, 1.0);
    vWorld = w.xyz;
    gl_Position = projectionMatrix * viewMatrix * w;
  }
`;

const fragment = /* glsl */ `
  uniform vec3 uSea;
  uniform vec3 uFogColor;
  uniform float uFogNear;
  uniform float uFogFar;
  uniform vec4 uBounds;   // the tile: minX, minZ, maxX, maxZ
  uniform vec4 uMerc;     // the tile's mercator bounds, extended linearly beyond it
  uniform vec2 uSize;
  uniform float uGrid;    // graticule spacing in degrees (0 = off)
  uniform float uGridIn;  // the grid fades in over this distance from the tile's edge
  varying vec3 vWorld;

  float gridLine(float value, float interval) {
    float e = value / interval;
    float f = abs(fract(e - 0.5) - 0.5) / max(fwidth(e), 1e-5);
    return 1.0 - clamp(f / 1.3, 0.0, 1.0);
  }

  void main() {
    if (vWorld.x > uBounds.x && vWorld.x < uBounds.z && vWorld.z > uBounds.y && vWorld.z < uBounds.w) discard;
    vec3 col = uSea;
    if (uGrid > 0.0) {
      float mx = mix(uMerc.x, uMerc.z, vWorld.x / uSize.x + 0.5);
      float my = mix(uMerc.w, uMerc.y, vWorld.z / uSize.y + 0.5);
      float t = my / 6378137.0;
      float lon = degrees(mx / 6378137.0);
      float lat = degrees(atan((exp(t) - exp(-t)) * 0.5));
      float g = max(gridLine(lon, uGrid), gridLine(lat, uGrid));
      // fade in from the tile's edge: the lines never stop at a straight line that would outline the tile
      float out_ = max(max(uBounds.x - vWorld.x, vWorld.x - uBounds.z), max(uBounds.y - vWorld.z, vWorld.z - uBounds.w));
      g *= smoothstep(0.0, uGridIn, out_);
      col = mix(col, vec3(0.62, 0.82, 0.76), g * 0.07);
    }
    float fog = smoothstep(uFogNear, uFogFar, length(cameraPosition - vWorld));
    gl_FragColor = vec4(mix(col, uFogColor, fog), 1.0);
    #include <colorspace_fragment>
  }
`;

export function SeaBeyond({ frame, terrainUniforms }: {
  frame: SceneFrame;
  /** the tiled terrain's uniforms (fog, grid, mercator bounds), read every frame */
  terrainUniforms: React.RefObject<Record<string, THREE.IUniform> | null>;
}) {
  const span = Math.max(frame.sizeX, frame.sizeZ) * 30; // far past the fog: the edge of the plane is never seen
  const geometry = useMemo(() => new THREE.PlaneGeometry(span, span).rotateX(-Math.PI / 2), [span]);
  const material = useMemo(() => new THREE.ShaderMaterial({
    vertexShader: vertex,
    fragmentShader: fragment,
    uniforms: {
      uSea: { value: new THREE.Color(SEA_BEYOND) },
      uFogColor: { value: new THREE.Color("#07080a") },
      uFogNear: { value: 170 },
      uFogFar: { value: 380 },
      uBounds: { value: new THREE.Vector4(-frame.sizeX / 2, -frame.sizeZ / 2, frame.sizeX / 2, frame.sizeZ / 2) },
      uMerc: { value: new THREE.Vector4(0, 0, 1, 1) },
      uSize: { value: new THREE.Vector2(frame.sizeX, frame.sizeZ) },
      uGrid: { value: 0 },
      uGridIn: { value: 10 },
    },
  }), [frame.sizeX, frame.sizeZ]);
  useEffect(() => () => { geometry.dispose(); material.dispose(); }, [geometry, material]);
  useFrame(() => {
    const t = terrainUniforms.current;
    if (!t) return;
    const u = material.uniforms;
    u.uFogNear.value = t.uFogNear.value;
    u.uFogFar.value = t.uFogFar.value;
    u.uGrid.value = t.uGrid.value;
    u.uGridIn.value = t.uEdgeFade.value * 0.6;
    (u.uMerc.value as THREE.Vector4).copy(t.uMerc.value as THREE.Vector4);
  });
  // drawn first and below everything that sits on the map
  return <mesh geometry={geometry} material={material} renderOrder={-1} />;
}
