import * as THREE from "three";

export interface FitPadding { left?: number; right?: number; top?: number; bottom?: number }

/* Camera position + target that show every ground point (y = 0) inside the
   unpadded part of the screen, for a given tilt (from vertical) and azimuth.
   Binary-searches the distance, then slides the view so the points sit in the
   middle of the free area; repeated because perspective makes the two interact. */
export function fitView(base: THREE.PerspectiveCamera, size: { width: number; height: number }, pts: THREE.Vector3[],
  o: { tilt: number; azimuth: number; padding?: FitPadding; maxDistance: number }) {
  const { width: W, height: H } = size;
  const pad = { left: 0, right: 0, top: 0, bottom: 0, ...o.padding };
  const sx0 = -1 + (2 * pad.left) / W, sx1 = 1 - (2 * pad.right) / W;
  const sy0 = -1 + (2 * pad.bottom) / H, sy1 = 1 - (2 * pad.top) / H;
  const cam = base.clone();
  cam.aspect = W / H;
  cam.updateProjectionMatrix();
  const target = new THREE.Vector3();
  pts.forEach((v) => target.add(v));
  target.divideScalar(Math.max(pts.length, 1));
  const place = (d: number) => {
    const h = Math.sin(o.tilt) * d;
    cam.position.set(target.x + Math.sin(o.azimuth) * h, Math.cos(o.tilt) * d, target.z + Math.cos(o.azimuth) * h);
    cam.lookAt(target.x, 0, target.z);
    cam.updateMatrixWorld();
  };
  const extent = (d: number) => {
    place(d);
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const v of pts) {
      const n = v.clone().project(cam);
      if (n.z > 1) return null; // behind the camera
      x0 = Math.min(x0, n.x); x1 = Math.max(x1, n.x); y0 = Math.min(y0, n.y); y1 = Math.max(y1, n.y);
    }
    return { x0, x1, y0, y1 };
  };
  const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const ground = (nx: number, ny: number) => {
    const r = new THREE.Raycaster();
    r.setFromCamera(new THREE.Vector2(nx, ny), cam);
    const hit = new THREE.Vector3();
    return r.ray.intersectPlane(plane, hit) ? hit : null;
  };
  let d = 60;
  for (let iter = 0; iter < 4; iter++) {
    let lo = 0.5, hi = o.maxDistance;
    for (let i = 0; i < 32; i++) {
      const mid = (lo + hi) / 2;
      const e = extent(mid);
      if (e && e.x1 - e.x0 <= sx1 - sx0 && e.y1 - e.y0 <= sy1 - sy0) hi = mid; else lo = mid;
    }
    d = hi * 1.04;
    const e = extent(d);
    if (!e) break;
    const from = ground((e.x0 + e.x1) / 2, (e.y0 + e.y1) / 2), to = ground((sx0 + sx1) / 2, (sy0 + sy1) / 2);
    if (!from || !to) break;
    target.add(from.sub(to));
  }
  place(d);
  return { pos: cam.position.clone(), target: new THREE.Vector3(target.x, 0, target.z) };
}
