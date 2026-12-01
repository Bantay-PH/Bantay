import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import type { Terrain } from "../../lib/terrain";
import { mercX, mercY } from "../../lib/terrain";
import type { Exag } from "../exag";
import { createTerrainMaterial, tileMaterial, type TerrainMaterialOptions } from "../terrainMaterial";

/* Streaming quadtree terrain from AWS Terrain Tiles (Terrarium PNGs, CORS-enabled).
   Tiles are decoded and meshed in workers; nodes near the camera split until
   each mesh segment covers only a few pixels. Parents stay visible until all
   four children are ready, so there are never holes. */

const R = 6378137;
const WORLD = 2 * Math.PI * R;
const SEG = 64;
const POOL = 4;
const MAX_CACHE = 320;

/* Sentinel-2 cloudless 2016 by EOX IT Services GmbH (contains modified Copernicus
   Sentinel data 2016), CC BY 4.0. The 2016 mosaic is the openly licensed one. */
export const IMAGERY = {
  url: (z: number, x: number, y: number) => `https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/g/${z}/${y}/${x}.jpg`,
  maxZoom: 14,
  attribution: "Imagery: Sentinel-2 cloudless 2016 by EOX IT Services GmbH (modified Copernicus Sentinel data), CC BY 4.0",
};

interface ImgEntry { tex: THREE.Texture | null; users: number; state: "loading" | "ready" | "error"; waiters: (() => void)[]; started: number }

interface Node {
  key: string; z: number; x: number; y: number;
  cx: number; cz: number; size: number; // scene-space centre + width
  state: "idle" | "loading" | "ready" | "error";
  split?: boolean;
  mesh?: THREE.Mesh;
  mat?: THREE.ShaderMaterial;
  imgKey?: string;
  lastUsed: number;
}

interface Props {
  terrain: Terrain;              // only for its mercator frame + elevation range
  sizeX: number; sizeZ: number; unitM: number;
  rootZoom: number;
  maxZoom: number;
  exag: Exag;
  material: Omit<TerrainMaterialOptions, "minE" | "maxE" | "bounds">;
  opacity?: number;
  ring?: { center: [number, number, number]; radius: number; strength: number } | null;
  contour?: (distance: number) => number;
  splitFactor?: number;
  imagery?: boolean;
  grid?: boolean;
  onReady?: () => void;
  /** receives the uniforms every tile shares, so a caller can drive the data overlays (uOvA, uOvB) */
  uniformsOut?: React.RefObject<Record<string, THREE.IUniform> | null>;
}

function tileRange(z: number, w: number, s: number, e: number, n: number) {
  const n2 = 2 ** z;
  const tx = (lon: number) => Math.floor(((lon + 180) / 360) * n2);
  const ty = (lat: number) => Math.floor(((WORLD / 2 - mercY(lat)) / WORLD) * n2);
  return { x0: tx(w), x1: tx(e), y0: ty(n), y1: ty(s) };
}

export function TiledTerrain(p: Props) {
  const { camera } = useThree();
  const group = useRef<THREE.Group>(null);
  const b = p.terrain.meta.bounds;
  const merc = p.terrain.merc;
  const kx = p.sizeX / (merc.x1 - merc.x0);
  const kz = p.sizeZ / (merc.y1 - merc.y0);

  const material = useMemo(
    () =>
      createTerrainMaterial(
        { ...p.material, minE: p.terrain.meta.minElevation, maxE: p.terrain.meta.maxElevation,
          bounds: [-p.sizeX / 2, -p.sizeZ / 2, p.sizeX / 2, p.sizeZ / 2],
          merc: [merc.x0, merc.y0, merc.x1, merc.y1], size: [p.sizeX, p.sizeZ] },
        "tiled",
      ),
    [p.terrain], // eslint-disable-line react-hooks/exhaustive-deps
  );
  useEffect(() => () => material.dispose(), [material]);
  useEffect(() => {
    if (!p.uniformsOut) return;
    p.uniformsOut.current = material.uniforms;
    return () => { if (p.uniformsOut) p.uniformsOut.current = null; };
  }, [material, p.uniformsOut]);

  const state = useMemo(() => {
    const nodes = new Map<string, Node>();
    const make = (z: number, x: number, y: number): Node => {
      const key = `${z}/${x}/${y}`;
      let n = nodes.get(key);
      if (!n) {
        const tile = WORLD / 2 ** z;
        const left = -WORLD / 2 + x * tile, top = WORLD / 2 - y * tile;
        const cxM = left + tile / 2, cyM = top - tile / 2;
        n = { key, z, x, y, state: "idle", lastUsed: 0, size: tile * kx,
              cx: (cxM - merc.x0) * kx - p.sizeX / 2, cz: (merc.y1 - cyM) * kz - p.sizeZ / 2 };
        nodes.set(key, n);
      }
      return n;
    };
    const r = tileRange(p.rootZoom, b.west, b.south, b.east, b.north);
    const roots: Node[] = [];
    for (let x = r.x0; x <= r.x1; x++) for (let y = r.y0; y <= r.y1; y++) roots.push(make(p.rootZoom, x, y));
    const workers = Array.from({ length: POOL }, () => new Worker(new URL("./tileWorker.ts", import.meta.url), { type: "module" }));
    return { nodes, make, roots, workers, queue: [] as Node[], busy: new Set<number>(), seq: 0, pending: new Map<number, Node>(),
             frame: 0, readyFired: false, lastOpaque: true as boolean, images: new Map<string, ImgEntry>(), loader: new THREE.TextureLoader().setCrossOrigin("anonymous") };
  }, [p.terrain, p.rootZoom]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const st = state;
    st.workers.forEach((w, wi) => {
      w.onmessage = (ev) => {
        const d = ev.data;
        const node = st.pending.get(d.id);
        st.pending.delete(d.id);
        st.busy.delete(wi);
        if (!node) return;
        if (!d.ok) { node.state = "error"; return; }
        const g = new THREE.BufferGeometry();
        g.setAttribute("position", new THREE.BufferAttribute(d.pos, 3));
        g.setAttribute("elev", new THREE.BufferAttribute(d.elev, 1));
        g.setAttribute("grad", new THREE.BufferAttribute(d.grad, 2));
        g.setAttribute("skirt", new THREE.BufferAttribute(d.skirt, 1));
        g.setIndex(new THREE.BufferAttribute(d.index, 1));
        // generous bounds: heights are applied in the shader
        g.boundingSphere = new THREE.Sphere(new THREE.Vector3(node.cx, 0, node.cz), node.size * 0.75 + 20);
        g.setAttribute("uv", new THREE.BufferAttribute(d.uv, 2));
        const mat = tileMaterial(material);
        mat.transparent = material.transparent;
        mat.depthWrite = material.depthWrite;
        const m = new THREE.Mesh(g, mat);
        m.frustumCulled = true;
        m.visible = false;
        node.mesh = m;
        node.mat = mat;
        node.state = "ready";
        group.current?.add(m);
        attachImagery(node);
      };
    });
    return () => {
      st.workers.forEach((w) => w.terminate());
      st.nodes.forEach((n) => { n.mesh?.geometry.dispose(); n.mat?.dispose(); });
      st.images.forEach((e) => e.tex?.dispose());
    };
  }, [state, material]);

  // Imagery: use the tile's own z/x/y, or its ancestor at the imagery's max zoom.
  const attachImagery = (n: Node) => {
    const iz = Math.min(n.z, IMAGERY.maxZoom);
    const dz = n.z - iz;
    const ax = n.x >> dz, ay = n.y >> dz;
    const key = `${iz}/${ax}/${ay}`;
    const scale = 1 / 2 ** dz;
    n.imgKey = key;
    n.mat!.uniforms.uMapXform.value.set((n.x - ax * 2 ** dz) * scale, (n.y - ay * 2 ** dz) * scale, scale, 0);
    let e = state.images.get(key);
    const apply = () => {
      if (!n.mat || n.imgKey !== key || !e?.tex) return;
      n.mat.uniforms.uMap.value = e.tex;
      n.mat.uniforms.uMapXform.value.w = 1;
    };
    if (!e) {
      e = { tex: null, users: 0, state: "loading", waiters: [], started: performance.now() };
      state.images.set(key, e);
      const entry = e;
      state.loader.load(
        IMAGERY.url(iz, ax, ay),
        (tex) => {
          tex.colorSpace = THREE.SRGBColorSpace;
          tex.flipY = false;
          tex.anisotropy = 8;
          tex.generateMipmaps = true;
          tex.minFilter = THREE.LinearMipmapLinearFilter;
          entry.tex = tex;
          entry.state = "ready";
          entry.waiters.splice(0).forEach((f) => f());
        },
        undefined,
        () => { entry.state = "error"; },
      );
    }
    e.users++;
    if (e.state === "ready") apply();
    else e.waiters.push(apply);
  };

  const releaseImagery = (n: Node) => {
    const key = n.imgKey;
    if (!key) return;
    n.imgKey = undefined;
    const e = state.images.get(key);
    if (!e) return;
    e.users--;
    if (e.users <= 0 && e.state !== "loading") {
      e.tex?.dispose();
      state.images.delete(key);
    }
  };

  const imageryDone = (n: Node) => {
    if (!p.imagery || !n.imgKey) return true;
    const e = state.images.get(n.imgKey);
    // a stalled image request must not freeze the LOD: give up waiting after 5 s
    return !e || e.state !== "loading" || performance.now() - e.started > 5000;
  };

  const request = (n: Node) => {
    if (n.state !== "idle") return;
    n.state = "loading";
    state.queue.push(n);
  };

  const pump = () => {
    // nearest-first among queued
    if (!state.queue.length) return;
    const cam = camera.position;
    state.queue.sort((a, c) => (a.z - c.z) * 1000 + (Math.hypot(a.cx - cam.x, a.cz - cam.z) - Math.hypot(c.cx - cam.x, c.cz - cam.z)) / Math.max(a.size, 1e-6));
    for (let wi = 0; wi < state.workers.length && state.queue.length; wi++) {
      if (state.busy.has(wi)) continue;
      const n = state.queue.shift()!;
      const id = ++state.seq;
      state.pending.set(id, n);
      state.busy.add(wi);
      state.workers[wi].postMessage({
        id, z: n.z, x: n.x, y: n.y, seg: SEG,
        mx0: merc.x0, mx1: merc.x1, my0: merc.y0, my1: merc.y1, sizeX: p.sizeX, sizeZ: p.sizeZ, unitM: p.unitM,
        skirt: Math.max(n.size * 0.02, 0.002),
      });
    }
  };

  const inside = (n: Node) =>
    n.cx + n.size / 2 > -p.sizeX / 2 && n.cx - n.size / 2 < p.sizeX / 2 &&
    n.cz + n.size / 2 > -p.sizeZ / 2 && n.cz - n.size / 2 < p.sizeZ / 2;

  useFrame(() => {
    const st = state;
    st.frame++;
    const u = material.uniforms;
    u.uExag.value = p.exag.land;
    u.uSeaExag.value = p.exag.sea;
    u.uUnit.value = p.unitM;
    u.uTime.value += 1 / 60;
    u.uOpacity.value += ((p.opacity ?? 1) - u.uOpacity.value) * 0.12;
    u.uImagery.value += ((p.imagery ? 1 : 0) - u.uImagery.value) * 0.08;
    // Opaque unless see-through: transparent terrain gets depth-sorted against the
    // water each frame, and the order flipping as the camera moves reads as blinking.
    const opaque = u.uOpacity.value > 0.995;
    if (material.depthWrite !== opaque || st.lastOpaque !== opaque) {
      st.lastOpaque = opaque;
      material.depthWrite = opaque;
      material.transparent = !opaque;
      st.nodes.forEach((n) => { if (n.mat) { n.mat.depthWrite = opaque; n.mat.transparent = !opaque; } });
    }
    if (p.ring) {
      u.uRingCenter.value.set(...p.ring.center);
      u.uRingRadius.value = p.ring.radius;
      u.uRingStrength.value += (p.ring.strength - u.uRingStrength.value) * 0.08;
    } else u.uRingStrength.value *= 0.9;
    const cam = camera.position;
    const camDist = Math.hypot(cam.x, cam.y, cam.z);
    // keep the fog band beyond the map when zoomed far out (unchanged at the home view)
    const fogScale = Math.max(1, camDist / 220);
    u.uFogNear.value = p.material.fogNear * fogScale;
    u.uFogFar.value = p.material.fogFar * fogScale;
    // and soften the map's rectangular edge in proportion, so it never reads as a hard line
    if (p.material.edgeFade) u.uEdgeFade.value = p.material.edgeFade * fogScale ** 1.6;
    if (p.contour) u.uContour.value = p.contour(Math.max(cam.y, 0.01));
    if (p.grid !== false) {
      const km = (Math.max(cam.y, 0.001) * p.unitM) / 1000;
      u.uGrid.value = km > 700 ? 2 : km > 250 ? 1 : km > 90 ? 0.5 : km > 30 ? 0.1 : km > 8 ? 0.05 : 0.01;
    } else u.uGrid.value = 0;

    if (st.frame % 2) { pump(); return; }
    const visible = new Set<Node>();
    const split = p.splitFactor ?? 0.38;
    const walk = (n: Node) => {
      if (!inside(n)) return;
      n.lastUsed = st.frame;
      if (n.state === "idle") request(n);
      const d = Math.max(Math.hypot(n.cx - cam.x, cam.y - 0, n.cz - cam.z) - n.size * 0.7, 1e-3);
      // hysteresis: split above `split`, merge back only below 70% of it (no LOD thrash)
      const ratio = n.size / d;
      const want = n.z < p.maxZoom && (n.split ? ratio > split * 0.7 : ratio > split);
      n.split = want;
      if (want) {
        const kids = [0, 1].flatMap((dx) => [0, 1].map((dy) => st.make(n.z + 1, n.x * 2 + dx, n.y * 2 + dy))).filter(inside);
        kids.forEach((k) => { k.lastUsed = st.frame; if (k.state === "idle") request(k); });
        // Swap to the children only once their geometry AND imagery are in, so a
        // half-loaded tile never shows as a flat untextured patch.
        const done = (k: Node) => k.state === "error" || (k.state === "ready" && imageryDone(k));
        if (kids.every(done)) {
          kids.forEach((k) => (k.state === "ready" ? walk(k) : null));
          if (kids.some((k) => k.state === "error") && n.state === "ready") visible.add(n);
          return;
        }
      }
      if (n.state === "ready") visible.add(n);
    };
    st.roots.forEach(walk);
    st.nodes.forEach((n) => { if (n.mesh) n.mesh.visible = visible.has(n); });
    if (!st.readyFired && st.roots.every((r) => r.state === "ready" || r.state === "error" || !inside(r))) {
      st.readyFired = true;
      p.onReady?.();
    }
    // evict old geometry
    if (st.nodes.size > MAX_CACHE) {
      const old = [...st.nodes.values()].filter((n) => n.z > p.rootZoom && n.mesh && !visible.has(n) && st.frame - n.lastUsed > 120)
        .sort((a, c) => a.lastUsed - c.lastUsed).slice(0, st.nodes.size - MAX_CACHE);
      for (const n of old) {
        group.current?.remove(n.mesh!);
        n.mesh!.geometry.dispose();
        n.mat?.dispose();
        releaseImagery(n);
        n.mesh = undefined;
        n.mat = undefined;
        n.state = "idle";
      }
    }
    pump();
  });

  return <group ref={group} />;
}

export const lonLatMerc = (lon: number, lat: number) => [mercX(lon), mercY(lat)] as const;
