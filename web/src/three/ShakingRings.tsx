import { useMemo } from "react";
import * as THREE from "three";
import { EMBER } from "../lib/data";
import { radiusFor } from "../lib/shaking";

export const RING_LEVELS = [5, 6, 7, 8, 9];

/* Estimated intensity zones (MMI V-IX) as translucent bands on the ground,
   centred on the epicentre. `unitKm` converts km to scene units. */
export function ShakingRings({ x, z, mag, depth, unitKm }: { x: number; z: number; mag: number; depth: number; unitKm: number }) {
  const rings = useMemo(() => {
    const r = RING_LEVELS.map((L) => radiusFor(mag, depth, L) / unitKm);
    return RING_LEVELS.map((L, i) => ({ L, outer: r[i], inner: r[i + 1] ?? 0, color: EMBER[i] })).filter((b) => b.outer > 0);
  }, [mag, depth, unitKm]);
  return (
    <group position={[x, 0.06, z]}>
      {rings.map((b) => (
        <group key={b.L}>
          <mesh rotation-x={-Math.PI / 2} renderOrder={5}>
            <ringGeometry args={[Math.max(b.inner, 0.0001), b.outer, 160]} />
            <meshBasicMaterial color={b.color} transparent opacity={0.16 + 0.05 * (b.L - 5)} depthTest={false} depthWrite={false} side={THREE.DoubleSide} />
          </mesh>
          <mesh rotation-x={-Math.PI / 2} renderOrder={6}>
            <ringGeometry args={[b.outer * 0.992, b.outer, 160]} />
            <meshBasicMaterial color={b.color} transparent opacity={0.85} depthTest={false} depthWrite={false} side={THREE.DoubleSide} />
          </mesh>
        </group>
      ))}
    </group>
  );
}
