import { useFrame } from "@react-three/fiber";
import { forwardRef, useEffect, useMemo } from "react";
import * as THREE from "three";
import { elevToY, sampleElevation, type SceneFrame, type Terrain } from "../lib/terrain";
import { createTerrainMaterial, type TerrainMaterialOptions } from "./terrainMaterial";

interface Props {
  terrain: Terrain;
  frame: SceneFrame;
  segments: number; // along the longer side
  material: Omit<TerrainMaterialOptions, "minE" | "maxE">;
  ring?: { center: [number, number, number]; radius: number; strength: number } | null;
  opacity?: number;
}

export function buildTerrainGeometry(terrain: Terrain, frame: SceneFrame, segments: number): THREE.BufferGeometry {
  const aspect = frame.sizeZ / frame.sizeX;
  const segX = aspect <= 1 ? segments : Math.round(segments / aspect);
  const segZ = aspect <= 1 ? Math.round(segments * aspect) : segments;
  const geo = new THREE.PlaneGeometry(frame.sizeX, frame.sizeZ, segX, segZ);
  geo.rotateX(-Math.PI / 2); // row 0 -> north (-Z)
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const elev = new Float32Array(pos.count);
  for (let row = 0; row <= segZ; row++) {
    for (let col = 0; col <= segX; col++) {
      const i = row * (segX + 1) + col;
      const e = sampleElevation(terrain, col / segX, row / segZ);
      elev[i] = e;
      pos.setY(i, elevToY(frame, e));
    }
  }
  geo.setAttribute("elev", new THREE.BufferAttribute(elev, 1));
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return geo;
}

export const TerrainMesh = forwardRef<THREE.Mesh, Props>(function TerrainMesh(
  { terrain, frame, segments, material, ring, opacity = 1 },
  ref,
) {
  const geometry = useMemo(() => buildTerrainGeometry(terrain, frame, segments), [terrain, frame, segments]);
  const mat = useMemo(
    () => createTerrainMaterial({ ...material, minE: terrain.meta.minElevation, maxE: terrain.meta.maxElevation }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [terrain],
  );

  useEffect(() => () => geometry.dispose(), [geometry]);
  useEffect(() => () => mat.dispose(), [mat]);

  useEffect(() => {
    const u = mat.uniforms;
    u.uFogNear.value = material.fogNear;
    u.uFogFar.value = material.fogFar;
    u.uWaterLevel.value = material.waterLevel;
    u.uContour.value = material.contour;
  }, [mat, material.fogNear, material.fogFar, material.waterLevel, material.contour]);

  useEffect(() => {
    const u = mat.uniforms;
    if (ring) {
      u.uRingCenter.value.set(...ring.center);
      u.uRingRadius.value = ring.radius;
    }
  }, [mat, ring?.center[0], ring?.center[2], ring?.radius]); // eslint-disable-line react-hooks/exhaustive-deps

  useFrame((state, dt) => {
    const u = mat.uniforms;
    u.uTime.value = state.clock.elapsedTime;
    const targetRing = ring ? ring.strength : 0;
    u.uRingStrength.value += (targetRing - u.uRingStrength.value) * Math.min(1, dt * 4);
    u.uOpacity.value += (opacity - u.uOpacity.value) * Math.min(1, dt * 5);
    const opaque = u.uOpacity.value > 0.995;
    mat.depthWrite = opaque;
    mat.transparent = !opaque;
  });

  return <mesh ref={ref} geometry={geometry} material={mat} renderOrder={0} />;
});
