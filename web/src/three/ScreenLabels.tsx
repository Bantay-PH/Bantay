import { useFrame } from "@react-three/fiber";
import { useMemo, useRef } from "react";
import * as THREE from "three";
import { groundY, useExag } from "./exag";

/* DOM labels anchored to 3D points. The labels live in a normal React overlay
   (no nested roots); this projector moves them every frame. */

/** pos: fixed scene position. If elevM is set, y follows the dynamic ground
    (exaggeration) and `lift` is added in scene units, scaled by `liftScale(distance)`. */
export type LabelAnchor = {
  id: string; pos: [number, number, number]; elevM?: number; lift?: number; scaleLift?: boolean;
  /** scale the lift like a GroundAnchor with the same `scaleWithDistance`, so a label tracks the top of its marker */
  scale?: { ref: number; min: number; max: number };
  /** Decluttering. A label with `box` takes part: "above" sits on top of its point, "center" is
      centred on it. One marked `yields` is hidden while it would overlap a label listed before it. */
  box?: "above" | "center";
  yields?: boolean;
  /** with `yields`: show at most this many yielding labels (the first that fit, in list order) */
  maxShown?: number;
};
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
  const sizes = useRef(new Map<string, { w: number; h: number }>());
  const frameNo = useRef(0);
  useFrame(({ camera, size }) => {
    const remeasure = frameNo.current++ % 20 === 0; // label text changes rarely; sizes are cached between checks
    const kept: [number, number, number, number][] = [];
    let yielded = 0;
    for (const a of anchors) {
      const el = refs.current.get(a.id);
      if (!el) continue;
      let y = a.pos[1];
      if (a.elevM != null) {
        const g = Math.max(groundY(exag, a.elevM), 0);
        let lift = a.lift ?? 0;
        if (a.scale) {
          v.set(a.pos[0], g, a.pos[2]);
          lift *= Math.min(a.scale.max, Math.max(a.scale.min, camera.position.distanceTo(v) / a.scale.ref));
        } else if (a.scaleLift) {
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
      let show = onScreen;
      if (a.box && onScreen) {
        let m = sizes.current.get(a.id);
        if (!m || remeasure) {
          const inner = el.firstElementChild as HTMLElement | null;
          m = { w: inner?.offsetWidth ?? 0, h: inner?.offsetHeight ?? 0 };
          sizes.current.set(a.id, m);
        }
        const faded = (el.firstElementChild as HTMLElement | null)?.classList.contains("hidden");
        if (m.w > 0 && !faded) {
          const pad = 3;
          const x0 = x - m.w / 2 - pad, x1 = x + m.w / 2 + pad;
          const y0 = (a.box === "above" ? sy - m.h - 8 : sy - m.h / 2) - pad, y1 = (a.box === "above" ? sy : sy + m.h / 2) + pad;
          if (a.yields && (yielded >= (a.maxShown ?? Infinity) || kept.some(([p0, q0, p1, q1]) => x0 < p1 && x1 > p0 && y0 < q1 && y1 > q0))) show = false;
          else { kept.push([x0, y0, x1, y1]); if (a.yields) yielded++; }
        }
      }
      el.style.visibility = show ? "visible" : "hidden";
    }
  });
  return null;
}
