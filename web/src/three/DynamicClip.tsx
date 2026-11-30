import { useFrame } from "@react-three/fiber";
import type * as THREE from "three";

/* Keeps depth precision high at every zoom: the near plane follows the camera's
   height above the ground, so distant coastlines and the sea never z-fight. */
export function DynamicClip({ minNear = 0.005, ratio = 0.02, minFar = 600 }: { minNear?: number; ratio?: number; minFar?: number }) {
  useFrame(({ camera }) => {
    const cam = camera as THREE.PerspectiveCamera;
    const h = Math.max(Math.abs(cam.position.y), 0.01);
    const near = Math.max(minNear, h * ratio);
    const far = Math.max(minFar, cam.position.length() * 6);
    if (Math.abs(cam.near - near) / cam.near > 0.05 || Math.abs(cam.far - far) / cam.far > 0.05) {
      cam.near = near;
      cam.far = far;
      cam.updateProjectionMatrix();
    }
  });
  return null;
}
