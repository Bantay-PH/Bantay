import { Line } from "@react-three/drei";
import { useFrame } from "@react-three/fiber";
import { useMemo, useRef } from "react";
import * as THREE from "three";
import { useExag } from "./exag";
import { useMap } from "./MapStage";

/* Geographic rings (lon/lat) outlined on the ground: a town's boundary, a flood's footprint. */
export function GeoOutline({ rings, color = "#3ddc84", dashed = true }: { rings: [number, number][][]; color?: string; dashed?: boolean }) {
  const { project } = useMap();
  const exag = useExag();
  const g = useRef<THREE.Group>(null);
  // heights in metres / unit; the group's y-scale applies the live exaggeration
  const lines = useMemo(() => rings.filter((r) => r.length > 2).map((ring) => ring.map(([lon, lat]) => {
    const p = project(lon, lat);
    return new THREE.Vector3(p.x, (Math.max(p.elev, 0) + 40) / exag.unitM, p.z);
  })), [rings, project, exag.unitM]);
  useFrame(() => { if (g.current) g.current.scale.y = exag.land; });
  if (!lines.length) return null;
  return (
    <group ref={g}>
      {lines.map((pts, i) => (
        <group key={i}>
          <Line points={pts} color={color} lineWidth={5} transparent opacity={0.16} depthTest={false} renderOrder={8} />
          <Line points={pts} color={color} lineWidth={1.6} transparent opacity={0.95} dashed={dashed} dashSize={0.18} gapSize={0.1} depthTest={false} renderOrder={9} />
        </group>
      ))}
    </group>
  );
}
