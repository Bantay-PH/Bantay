import { useFrame } from "@react-three/fiber";
import { useMemo, useRef } from "react";
import * as THREE from "three";
import { groundY, useExag } from "./exag";

/* DOM labels anchored to 3D points. The labels live in a normal React overlay
   (no nested roots); this projector moves them every frame. */

/** pos: fixed scene position. If elevM is set, y follows the dynamic ground
    (exaggeration) and `lift` is added in scene units, scaled by `liftScale(distance)`. */
export type LabelAnchor = { id: string; pos: [number, number, number]; elevM?: number; lift?: number; scaleLift?: boolean };
export type LabelRefs = React.RefObject<Map<string, HTMLElement>>;

export function useLabelRefs() {
  return useRef(new Map<string, HTMLElement>());
}

export function labelRef(refs: LabelRefs, id: string) {
  return (el: HTMLElement | null) => {
    if (el) refs.current.set(id, el);
    else refs.current.delete(id);
  };
}

export function LabelProjector({ anchors, refs }: { anchors: LabelAnchor[]; refs: LabelRefs }) {
  const v = useMemo(() => new THREE.Vector3(), []);
  const exag = useExag();
  useFrame(({ camera, size }) => {
    for (const a of anchors) {
      const el = refs.current.get(a.id);
      if (!el) continue;
      let y = a.pos[1];
      if (a.elevM != null) {
        const g = Math.max(groundY(exag, a.elevM), 0);
        let lift = a.lift ?? 0;
        if (a.scaleLift) {
          v.set(a.pos[0], g, a.pos[2]);
          lift *= Math.min(1, Math.max(0.06, camera.position.distanceTo(v) / 120));
        }
        y = g + lift;
      }
      v.set(a.pos[0], y, a.pos[2]).project(camera);
      const onScreen = v.z > -1 && v.z < 1 && Math.abs(v.x) < 1.1 && Math.abs(v.y) < 1.1;
      const x = (v.x * 0.5 + 0.5) * size.width;
      const sy = (-v.y * 0.5 + 0.5) * size.height;
      el.style.transform = `translate3d(${x.toFixed(1)}px, ${sy.toFixed(1)}px, 0)`;
      el.style.visibility = onScreen ? "visible" : "hidden";
    }
  });
  return null;
}
