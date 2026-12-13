import { CameraControls } from "@react-three/drei";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { Bloom, EffectComposer, SMAA, Vignette } from "@react-three/postprocessing";
import { createContext, forwardRef, useContext, useEffect, useImperativeHandle, useMemo, useRef, useState, type ReactNode } from "react";
import * as THREE from "three";
import { loadTerrain, lonLatToUV, makeFrame, sampleElevation, type SceneFrame, type Terrain } from "../lib/terrain";
import { GFX, IS_PHONE, mapTouch } from "../lib/device";
import { DynamicClip } from "./DynamicClip";
import { fitView } from "./fit";
import { ExagContext, contourFor, overviewExag, type Exag } from "./exag";
import { HudProbe } from "./HudProbe";
import { SeaBeyond } from "./SeaBeyond";
import { TerrainMesh } from "./TerrainMesh";
import { overviewEdge } from "./seaEdge";
import { TiledTerrain } from "./tiles/TiledTerrain";

/* Reusable country-scale satellite map: streaming terrain + imagery, HUD probe,
   flicker-safe rendering, and an imperative camera API for fly-to animations. */

export const UNIT_M = 10_000;
const MAX_DISTANCE = 520; // scene units (5,200 km): room to frame a whole storm track

export interface MapCtx {
  terrain: Terrain;
  frame: SceneFrame;
  exag: Exag;
  /** lon/lat -> scene x,z (+ ground elevation in metres) */
  project: (lon: number, lat: number) => { x: number; z: number; elev: number };
  /** the terrain's shared shader uniforms (null until the tiles exist): see TerrainOverlay */
  terrainUniforms: React.RefObject<Record<string, THREE.IUniform> | null>;
}
export const MapContext = createContext<MapCtx | null>(null);
export const useMap = () => useContext(MapContext)!;

export interface Padding { left?: number; right?: number; top?: number; bottom?: number }
export interface MapApi {
  /** fly so `lon,lat` is centred, `distanceKm` from the camera, at `tiltDeg` from vertical;
      with `padding` (px) it is centred in the area the padding leaves free, as in fitPoints */
  flyTo: (lon: number, lat: number, distanceKm: number, opts?: { tiltDeg?: number; azimuthDeg?: number; seconds?: number; padding?: Padding }) => Promise<void>;
  /** fly so every point is on screen inside the padded area (px), at `tiltDeg` from vertical */
  fitPoints: (pts: { lon: number; lat: number }[], opts?: { tiltDeg?: number; azimuthDeg?: number; seconds?: number; padding?: Padding }) => Promise<void>;
  home: (seconds?: number) => Promise<void>;
  controls: () => CameraControls | null;
}

type V3 = [number, number, number];
const HOME: { pos: V3; target: V3 } = { pos: [16, 132, 168], target: [-12, 0, 20] };

function Inner({ terrain, children, apiRef, idleOrbit, onReady }: {
  terrain: Terrain; children?: ReactNode; apiRef: React.RefObject<MapApi | null>; idleOrbit: boolean; onReady?: () => void;
}) {
  const frame = useMemo(() => makeFrame(terrain, UNIT_M, 14, 3), [terrain]);
  const exag = useMemo<Exag>(() => ({ land: 14, sea: 3.5, unitM: UNIT_M }), []);
  const controls = useRef<CameraControls>(null);
  const [tilesReady, setTilesReady] = useState(false);
  const { camera } = useThree();
  const size = useThree((st) => st.size);

  const project = useMemo(
    () => (lon: number, lat: number) => {
      const [u, v] = lonLatToUV(terrain, lon, lat);
      return { x: (u - 0.5) * frame.sizeX, z: (v - 0.5) * frame.sizeZ, elev: Math.max(sampleElevation(terrain, u, v), 0) };
    },
    [terrain, frame],
  );

  // The whole country: the tuned wide-screen view, or a fitted one on portrait phones.
  const homeView = (): { pos: V3; target: V3 } => {
    if (!IS_PHONE) return HOME;
    const corners = [[116.9, 4.6], [126.6, 4.6], [126.6, 21.1], [116.9, 21.1]].map(([lo, la]) => { const q = project(lo, la); return new THREE.Vector3(q.x, 0, q.z); });
    const v = fitView(camera as THREE.PerspectiveCamera, size, corners, { tilt: THREE.MathUtils.degToRad(24), azimuth: THREE.MathUtils.degToRad(6),
      maxDistance: MAX_DISTANCE, padding: { top: 70, bottom: 16, left: 6, right: 6 } });
    return { pos: [v.pos.x, v.pos.y, v.pos.z], target: [v.target.x, 0, v.target.z] };
  };

  // One-time opening shot (must not re-run when the parent re-renders).
  const opened = useRef(false);
  const readyCb = useRef(onReady);
  readyCb.current = onReady;
  useEffect(() => {
    const c = controls.current;
    if (!c || opened.current) return;
    opened.current = true;
    c.dollyToCursor = true;
    mapTouch(c);
    c.setLookAt(36, 230, 230, -12, 0, 14, false);
    c.smoothTime = 1.6;
    const h = homeView();
    c.setLookAt(...h.pos, ...h.target, true);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const c = controls.current;
    if (!c) return;
    const wait = (s: number) => new Promise<void>((r) => window.setTimeout(r, s * 1000));
    // A move is done once its time is up (about 96% of the way with smoothTime = 0.4 × seconds).
    // Waiting for full rest instead adds seconds of imperceptible creep, so a following move
    // would start after a visible pause; starting it now blends the two.
    const settle = (move: Promise<unknown>, seconds: number) => Promise.race([move, wait(seconds)]).then(() => undefined);
    apiRef.current = {
      controls: () => controls.current,
      home: async (seconds = 1.6) => {
        const k = controls.current;
        if (!k) return;
        k.smoothTime = seconds * 0.45;
        const h = homeView();
        k.setLookAt(...h.pos, ...h.target, true);
        await wait(seconds);
      },
      flyTo: async (lon, lat, distanceKm, opts = {}) => {
        const k = controls.current;
        if (!k) return;
        const p = project(lon, lat);
        const d = distanceKm / (UNIT_M / 1000);
        const tilt = THREE.MathUtils.degToRad(opts.tiltDeg ?? 40);
        const az = opts.azimuthDeg != null ? THREE.MathUtils.degToRad(opts.azimuthDeg) : k.azimuthAngle;
        const seconds = opts.seconds ?? 1.6;
        k.smoothTime = seconds * 0.4;
        const y = Math.cos(tilt) * d;
        const h = Math.sin(tilt) * d;
        let cx = p.x + Math.sin(az) * h, cz = p.z + Math.cos(az) * h, tx = p.x, tz = p.z;
        if (opts.padding) {
          // Put the point in the middle of the unpadded area instead of the middle of the screen:
          // sliding the camera along the ground moves the spot under any pixel by the same amount.
          const pad = { left: 0, right: 0, top: 0, bottom: 0, ...opts.padding };
          const cam = (camera as THREE.PerspectiveCamera).clone();
          cam.aspect = size.width / size.height;
          cam.updateProjectionMatrix();
          cam.position.set(cx, y, cz);
          cam.lookAt(p.x, 0, p.z);
          cam.updateMatrixWorld();
          const ray = new THREE.Raycaster();
          ray.setFromCamera(new THREE.Vector2((pad.left - pad.right) / size.width, (pad.bottom - pad.top) / size.height), cam);
          const hit = ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), new THREE.Vector3());
          if (hit) { const dx = p.x - hit.x, dz = p.z - hit.z; cx += dx; cz += dz; tx += dx; tz += dz; }
        }
        await settle(k.setLookAt(cx, y, cz, tx, 0, tz, true), seconds);
      },
      fitPoints: async (pts, opts = {}) => {
        const k = controls.current;
        if (!k || !pts.length) return;
        const P = pts.map(({ lon, lat }) => { const q = project(lon, lat); return new THREE.Vector3(q.x, 0, q.z); });
        const v = fitView(camera as THREE.PerspectiveCamera, size, P, {
          tilt: THREE.MathUtils.degToRad(opts.tiltDeg ?? 30),
          azimuth: opts.azimuthDeg != null ? THREE.MathUtils.degToRad(opts.azimuthDeg) : k.azimuthAngle,
          padding: opts.padding, maxDistance: MAX_DISTANCE,
        });
        k.smoothTime = (opts.seconds ?? 1.6) * 0.4;
        await settle(k.setLookAt(v.pos.x, v.pos.y, v.pos.z, v.target.x, 0, v.target.z, true), opts.seconds ?? 1.6);
      },
    };
    readyCb.current?.();
  }, [apiRef, project, camera, size]);

  useFrame((_, dt) => {
    const c = controls.current;
    if (!c) return;
    if (idleOrbit) c.azimuthAngle += dt * 0.01;
    Object.assign(exag, overviewExag(c.distance));
  });
  void camera;

  const terrainUniforms = useRef<Record<string, THREE.IUniform> | null>(null);
  const ctx = useMemo<MapCtx>(() => ({ terrain, frame, exag, project, terrainUniforms }), [terrain, frame, exag, project]);
  return (
    <MapContext.Provider value={ctx}>
      <ExagContext.Provider value={exag}>
        <CameraControls ref={controls} minDistance={0.2} maxDistance={MAX_DISTANCE} maxPolarAngle={Math.PI * 0.45} dollySpeed={0.8} />
        {!tilesReady && (
          <TerrainMesh terrain={terrain} frame={frame} segments={700}
            material={{ waterLevel: 0, contour: 1000, fogNear: 170, fogFar: 380, ...overviewEdge(frame),
            bounds: [-frame.sizeX / 2, -frame.sizeZ / 2, frame.sizeX / 2, frame.sizeZ / 2] }} />
        )}
        <TiledTerrain
          terrain={terrain} sizeX={frame.sizeX} sizeZ={frame.sizeZ} unitM={UNIT_M}
          rootZoom={5} maxZoom={14} exag={exag}
          material={{ waterLevel: 0, contour: 1000, fogNear: 170, fogFar: 380, ...overviewEdge(frame) }}
          contour={(h) => contourFor(h, UNIT_M)}
          imagery /* satellite everywhere */
          onReady={() => setTilesReady(true)}
          uniformsOut={terrainUniforms}
        />
        <SeaBeyond frame={frame} terrainUniforms={terrainUniforms} />
        <HudProbe terrain={terrain} frame={frame} />
        <DynamicClip />
        {children}
      </ExagContext.Provider>
    </MapContext.Provider>
  );
}

export const MapStage = forwardRef<MapApi | null, { children?: ReactNode; idleOrbit?: boolean; onReady?: () => void; fixed?: boolean }>(
  function MapStage({ children, idleOrbit = false, onReady, fixed = true }, ref) {
    const [terrain, setTerrain] = useState<Terrain | null>(null);
    const apiRef = useRef<MapApi | null>(null);
    useImperativeHandle(ref, () => ({
      flyTo: (...a) => apiRef.current?.flyTo(...a) ?? Promise.resolve(),
      fitPoints: (...a) => apiRef.current?.fitPoints(...a) ?? Promise.resolve(),
      home: (...a) => apiRef.current?.home(...a) ?? Promise.resolve(),
      controls: () => apiRef.current?.controls() ?? null,
    }), []);
    useEffect(() => {
      loadTerrain("overview").then(setTerrain);
    }, []);
    return (
      <Canvas
        dpr={GFX.dpr}
        camera={{ fov: 36, near: 0.05, far: 2000, position: [36, 230, 230] }}
        gl={{ antialias: false, powerPreference: "high-performance" }}
        style={fixed ? { position: "fixed", inset: 0 } : { position: "absolute", inset: 0 }}
      >
        <color attach="background" args={["#07080a"]} />
        {terrain && <Inner terrain={terrain} apiRef={apiRef} idleOrbit={idleOrbit} onReady={onReady}>{children}</Inner>}
        <EffectComposer multisampling={GFX.msaa} frameBufferType={THREE.UnsignedByteType}>
          <Bloom mipmapBlur intensity={0.9} luminanceThreshold={0.92} luminanceSmoothing={0.05} />
          <Vignette eskil={false} offset={0.18} darkness={0.85} />
          <SMAA />
        </EffectComposer>
      </Canvas>
    );
  },
);
