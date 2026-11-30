import { useLayoutEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import type { Quake } from "../lib/data";
import { EMBER } from "../lib/data";
import { lonLatToUV, type SceneFrame, type Terrain } from "../lib/terrain";

interface Props {
  quakes: Quake[];
  terrain: Terrain;
  frame: SceneFrame;
  now: Date;
  visible: boolean;
  onHover: (q: Quake | null, x?: number, y?: number) => void;
}

/* Located volcanic earthquakes, placed at true depth (with the scene's vertical
   exaggeration). Brighter = more recent; larger = higher magnitude. */
export function Hypocenters({ quakes, terrain, frame, now, visible, onHover }: Props) {
  const mesh = useRef<THREE.InstancedMesh>(null);

  const items = useMemo(() => {
    return quakes
      .map((q) => {
        const [u, v] = lonLatToUV(terrain, q.lon, q.lat);
        if (u < 0 || u > 1 || v < 0 || v > 1) return null;
        const ageDays = (now.getTime() - new Date(q.t.replace(" ", "T") + "+08:00").getTime()) / 86400000;
        return {
          q,
          pos: new THREE.Vector3((u - 0.5) * frame.sizeX, (-q.depth * 1000 * frame.exag) / frame.unitM, (v - 0.5) * frame.sizeZ),
          ageDays,
        };
      })
      .filter((x): x is NonNullable<typeof x> => !!x);
  }, [quakes, terrain, frame, now]);

  useLayoutEffect(() => {
    const m = mesh.current;
    if (!m) return;
    const o = new THREE.Object3D();
    const c = new THREE.Color();
    items.forEach((it, i) => {
      const mag = it.q.mag ?? 0.5;
      o.position.copy(it.pos);
      o.scale.setScalar(0.09 + Math.max(mag, 0) * 0.07);
      o.updateMatrix();
      m.setMatrixAt(i, o.matrix);
      const step = it.ageDays < 1 ? 4 : it.ageDays < 3 ? 3 : it.ageDays < 7 ? 2 : it.ageDays < 14 ? 1 : 0;
      c.set(EMBER[step]).multiplyScalar(step >= 3 ? 2.2 : 1.2);
      m.setColorAt(i, c);
    });
    m.count = items.length;
    m.instanceMatrix.needsUpdate = true;
    if (m.instanceColor) m.instanceColor.needsUpdate = true;
  }, [items]);

  if (!items.length) return null;
  return (
    <group visible={visible}>
      <instancedMesh
        ref={mesh}
        args={[undefined, undefined, Math.max(items.length, 1)]}
        onPointerMove={(e) => {
          if (!visible) return;
          e.stopPropagation();
          const it = e.instanceId != null ? items[e.instanceId] : null;
          onHover(it ? it.q : null, e.nativeEvent.offsetX, e.nativeEvent.offsetY);
        }}
        onPointerOut={() => onHover(null)}
      >
        <sphereGeometry args={[1, 16, 12]} />
        <meshBasicMaterial toneMapped={false} transparent opacity={0.92} />
      </instancedMesh>
    </group>
  );
}
