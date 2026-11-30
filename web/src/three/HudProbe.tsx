import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo } from "react";
import * as THREE from "three";
import { hud } from "../lib/hud";
import { sampleElevation, type SceneFrame, type Terrain } from "../lib/terrain";

const R = 6378137;

/* Writes cursor coordinates, ground elevation, camera altitude and heading into
   the shared HUD store every frame. */
export function HudProbe({ terrain, frame }: { terrain: Terrain; frame: SceneFrame }) {
  const { camera, raycaster, pointer, gl } = useThree();
  const plane = useMemo(() => new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), []);
  const hit = useMemo(() => new THREE.Vector3(), []);
  const dir = useMemo(() => new THREE.Vector3(), []);
  useEffect(() => {
    const el = gl.domElement;
    const on = () => (hud.active = true);
    const off = () => (hud.active = false);
    el.addEventListener("pointerenter", on);
    el.addEventListener("pointerleave", off);
    return () => {
      el.removeEventListener("pointerenter", on);
      el.removeEventListener("pointerleave", off);
      hud.active = false;
    };
  }, [gl]);
  useFrame(() => {
    hud.altKm = (camera.position.y * frame.unitM) / 1000;
    camera.getWorldDirection(dir);
    hud.heading = (Math.atan2(dir.x, -dir.z) * 180) / Math.PI;
    if (!hud.active) return;
    raycaster.setFromCamera(pointer, camera);
    if (!raycaster.ray.intersectPlane(plane, hit)) return;
    const u = hit.x / frame.sizeX + 0.5;
    const v = hit.z / frame.sizeZ + 0.5;
    if (u < 0 || u > 1 || v < 0 || v > 1) { hud.lat = hud.lon = hud.elev = NaN; return; }
    const mx = terrain.merc.x0 + u * (terrain.merc.x1 - terrain.merc.x0);
    const my = terrain.merc.y1 - v * (terrain.merc.y1 - terrain.merc.y0);
    hud.lon = (mx / R) * (180 / Math.PI);
    hud.lat = (Math.atan(Math.sinh(my / R)) * 180) / Math.PI;
    hud.elev = sampleElevation(terrain, u, v);
  });
  return null;
}
