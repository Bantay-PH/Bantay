import { Line } from "@react-three/drei";
import { useMemo } from "react";
import * as THREE from "three";
import { Beacon } from "./Beacon";
import { GroundAnchor } from "./GroundAnchor";
import { useMap } from "./MapStage";

/* A place carried over from the area lookup: a beacon on it and a dashed ring
   at `radiusKm` (e.g. the 100 km typhoon exposure radius). */
export function PlaceRing({ lat, lon, radiusKm, color = "#3ddc84" }: { lat: number; lon: number; radiusKm: number; color?: string }) {
  const { project } = useMap();
  const ring = useMemo(() => {
    const k = Math.cos((lat * Math.PI) / 180);
    return Array.from({ length: 129 }, (_, i) => {
      const a = (i / 128) * Math.PI * 2;
      const p = project(lon + (radiusKm / (111.32 * k)) * Math.cos(a), lat + (radiusKm / 110.57) * Math.sin(a));
      return new THREE.Vector3(p.x, 0.12, p.z);
    });
  }, [lat, lon, radiusKm, project]);
  const c = project(lon, lat);
  return (
    <group>
      <Line points={ring} color={color} lineWidth={1.6} dashed dashSize={0.45} gapSize={0.3} transparent opacity={0.9} depthTest={false} renderOrder={7} />
      <GroundAnchor x={c.x} z={c.z} elevM={c.elev} scaleWithDistance={{ ref: 120, min: 0.05, max: 1 }}>
        <Beacon position={[0, 0, 0]} color={color} height={4} width={0.4} intensity={1} />
      </GroundAnchor>
    </group>
  );
}
