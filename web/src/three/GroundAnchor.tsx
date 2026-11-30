import { useFrame, useThree } from "@react-three/fiber";
import { useRef, type ReactNode } from "react";
import type * as THREE from "three";
import { groundY, useExag } from "./exag";

/* Keeps children sitting on the (dynamically exaggerated) ground, and optionally
   scales them with camera distance so markers stay a sensible on-screen size. */
export function GroundAnchor({ x, z, elevM, scaleWithDistance, children }: {
  x: number; z: number; elevM: number; scaleWithDistance?: { ref: number; min: number; max: number }; children: ReactNode;
}) {
  const g = useRef<THREE.Group>(null);
  const exag = useExag();
  const { camera } = useThree();
  useFrame(() => {
    if (!g.current) return;
    g.current.position.set(x, Math.max(groundY(exag, elevM), 0), z);
    if (scaleWithDistance) {
      const d = camera.position.distanceTo(g.current.position);
      const s = Math.min(scaleWithDistance.max, Math.max(scaleWithDistance.min, d / scaleWithDistance.ref));
      g.current.scale.setScalar(s);
    }
  });
  return <group ref={g}>{children}</group>;
}
