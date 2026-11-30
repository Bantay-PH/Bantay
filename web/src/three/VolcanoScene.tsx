import { CameraControls, Line } from "@react-three/drei";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { Bloom, EffectComposer, SMAA, Vignette } from "@react-three/postprocessing";
import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import type { Quake, VolcanoDetail, VolcanoSummary } from "../lib/data";
import { GFX } from "../lib/device";
import { fmtNum } from "../lib/format";
import { elevToY, loadTerrain, lonLatToUV, makeFrame, type SceneFrame, type Terrain } from "../lib/terrain";
import { DynamicClip } from "./DynamicClip";
import { HudProbe } from "./HudProbe";
import { Hypocenters } from "./Hypocenters";
import { Plume, driftVector } from "./Plume";
import { LabelProjector, labelRef, useLabelRefs, type LabelAnchor, type LabelRefs } from "./ScreenLabels";
import { ExagContext, type Exag } from "./exag";
import { TerrainMesh } from "./TerrainMesh";
import { IMAGERY, TiledTerrain } from "./tiles/TiledTerrain";
import { Water } from "./Water";

const NOFX = typeof window !== "undefined" && new URLSearchParams(window.location.search).has("nofx");

interface Props {
  volcano: VolcanoSummary;
  detail: VolcanoDetail | null;
  xray: boolean;
}

const WATER_LEVEL: Record<string, number> = { taal: 6 };
const DEPTH_TICKS = [0, 2, 4, 6, 8, 10];

/** Find the true summit near the catalogue coordinate (within ~1.2 km). */
function findSummit(t: Terrain, lon: number, lat: number): { u: number; v: number; e: number } {
  const [u0, v0] = lonLatToUV(t, lon, lat);
  const { width: w, height: h, groundWidthM } = t.meta;
  const r = Math.round((1200 / groundWidthM) * w);
  let best = { u: u0, v: v0, e: -Infinity };
  const cx = Math.round(u0 * w), cy = Math.round(v0 * h);
  for (let y = Math.max(0, cy - r); y <= Math.min(h - 1, cy + r); y++) {
    for (let x = Math.max(0, cx - r); x <= Math.min(w - 1, cx + r); x++) {
      if ((x - cx) ** 2 + (y - cy) ** 2 > r * r) continue;
      const e = t.elevation[y * w + x];
      if (e > best.e) best = { u: (x + 0.5) / w, v: (y + 0.5) / h, e };
    }
  }
  return best;
}

function exaggeration(t: Terrain): number {
  const relief = Math.max(t.meta.maxElevation - Math.max(t.meta.minElevation, 0), 150);
  return Math.min(3, Math.max(1.6, (0.085 * t.meta.groundWidthM) / relief));
}

interface Layout {
  frame: SceneFrame;
  summit: { u: number; v: number; e: number };
  sx: number; sy: number; sz: number;
  span: number;
  depthX: number; depthZ: number;
  depthY: (km: number) => number;
}

function useLayout(terrain: Terrain | null, v: VolcanoSummary): Layout | null {
  return useMemo(() => {
    if (!terrain) return null;
    const frame = makeFrame(terrain, 1000, exaggeration(terrain));
    const summit = findSummit(terrain, v.lon, v.lat);
    const sx = (summit.u - 0.5) * frame.sizeX;
    const sz = (summit.v - 0.5) * frame.sizeZ;
    const span = Math.max(frame.sizeX, frame.sizeZ);
    return {
      frame, summit, sx, sz, span,
      sy: elevToY(frame, summit.e),
      depthX: sx - span * 0.32, depthZ: sz + span * 0.05,
      depthY: (km: number) => (-km * 1000 * frame.exag) / frame.unitM,
    };
  }, [terrain, v.lon, v.lat]);
}

function CraterGlow({ position, level }: { position: [number, number, number]; level: number }) {
  const light = useRef<THREE.PointLight>(null);
  useFrame((s) => {
    if (light.current) light.current.intensity = (2 + level * 2) * (0.85 + 0.15 * Math.sin(s.clock.elapsedTime * 2.3));
  });
  return (
    <group position={position}>
      <pointLight ref={light} color="#ff7a2e" distance={6} decay={2} />
      <mesh>
        <sphereGeometry args={[0.035 + level * 0.012, 16, 12]} />
        <meshBasicMaterial color={[2.2, 0.8, 0.25]} toneMapped={false} />
      </mesh>
    </group>
  );
}

function plumeStrength(v: VolcanoSummary): number {
  const t = (v.latest?.plumeText ?? "").toLowerCase();
  if (t.includes("voluminous") || t.includes("strong")) return 3;
  if (t.includes("moderate")) return 2;
  if (t.includes("weak")) return 1;
  return v.monitored ? 0.6 : 0;
}

function glowLevel(v: VolcanoSummary): number {
  const g = (v.latest?.glow ?? "").toLowerCase();
  if (g.includes("intense") || g.includes("strong")) return 3;
  if (g.includes("fair")) return 2;
  if (g.includes("faint") || g.includes("weak")) return 1;
  return 0;
}

function Scene({ terrain, layout, volcano, detail, xray, refs, anchors, onQuake, exag, controlsOut }: Props & {
  terrain: Terrain; layout: Layout; refs: LabelRefs; anchors: LabelAnchor[];
  onQuake: (q: Quake | null, x?: number, y?: number) => void;
  exag: Exag; controlsOut: React.RefObject<CameraControls | null>;
}) {
  const { frame, sx, sy, sz, span } = layout;
  const controls = useRef<CameraControls>(null);
  const [tilesReady, setTilesReady] = useState(false);
  const { camera, raycaster, pointer, gl } = useThree();
  useEffect(() => {
    const el = gl.domElement;
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -sy * 0.3);
    const hit = new THREE.Vector3();
    const onDbl = () => {
      const c = controls.current;
      if (!c) return;
      raycaster.setFromCamera(pointer, camera);
      if (!raycaster.ray.intersectPlane(plane, hit)) return;
      idle.current = false;
      c.smoothTime = 0.7;
      const d = Math.max(c.distance * 0.45, 0.6);
      const dir = new THREE.Vector3().subVectors(camera.position, c.getTarget(new THREE.Vector3())).normalize();
      c.setLookAt(hit.x + dir.x * d, hit.y + dir.y * d, hit.z + dir.z * d, hit.x, hit.y, hit.z, true);
    };
    el.addEventListener("dblclick", onDbl);
    return () => el.removeEventListener("dblclick", onDbl);
  }, [gl, camera, raycaster, pointer, sy]);
  const idle = useRef(true);
  const timer = useRef<number | undefined>(undefined);
  const waterLevel = WATER_LEVEL[volcano.slug] ?? 0.5;

  useEffect(() => {
    const c = controls.current;
    if (!c) return;
    controlsOut.current = c;
    c.dollyToCursor = true;
    c.setLookAt(sx + span * 0.7, sy + span * 0.7, sz + span * 1.0, sx, sy * 0.5, sz, false);
    c.smoothTime = 1.2;
    c.setLookAt(sx + span * 0.26, sy + span * 0.14, sz + span * 0.44, sx, sy * 0.55, sz, true);
  }, [sx, sy, sz, span]);

  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    const c = controls.current;
    if (!c) return;
    c.smoothTime = 0.8;
    if (xray) c.setLookAt(sx + span * 0.55, sy * 0.4, sz + span * 0.55, sx, -span * 0.1, sz, true);
    else c.setLookAt(sx + span * 0.26, sy + span * 0.14, sz + span * 0.44, sx, sy * 0.55, sz, true);
  }, [xray, sx, sy, sz, span]);

  useFrame((_, dt) => {
    if (controls.current && idle.current) controls.current.azimuthAngle += dt * 0.012;
  });

  const plumeM = Math.max(volcano.latest?.plumeHeight ?? 0, 350);
  const strength = plumeStrength(volcano);
  const glow = glowLevel(volcano);
  const now = useMemo(() => new Date(), []);
  const dy = layout.depthY;

  return (
    <>
      <CameraControls
        ref={controls}
        minDistance={0.15}
        maxDistance={span * 2.2}
        dollySpeed={0.8}
        maxPolarAngle={xray ? Math.PI * 0.8 : Math.PI * 0.47}
        onStart={() => {
          idle.current = false;
          window.clearTimeout(timer.current);
          timer.current = window.setTimeout(() => (idle.current = true), 12000);
        }}
      />
      {!tilesReady && (
        <TerrainMesh
          terrain={terrain}
          frame={frame}
          segments={terrain.meta.width >= 1024 ? 640 : 420}
          opacity={xray ? 0.22 : 1}
          material={{ waterLevel, contour: 100, fogNear: span * 0.55, fogFar: span * 1.5, edgeFade: 0.18 }}
          ring={volcano.pdzKm ? { center: [sx, 0, sz], radius: volcano.pdzKm, strength: 1 } : null}
        />
      )}
      <TiledTerrain
        terrain={terrain} sizeX={frame.sizeX} sizeZ={frame.sizeZ} unitM={frame.unitM}
        rootZoom={10} maxZoom={15} exag={exag} splitFactor={0.42}
        opacity={xray ? 0.22 : 1}
        material={{ waterLevel, contour: 100, fogNear: span * 0.55, fogFar: span * 1.5, edgeFade: span * 0.18 }}
        ring={volcano.pdzKm ? { center: [sx, 0, sz], radius: volcano.pdzKm, strength: 1 } : null}
        contour={(h) => (h > 5 ? 100 : h > 2 ? 50 : 20)}
        imagery /* satellite everywhere */
        onReady={() => setTilesReady(true)}
      />
      <Water
        y={elevToY(frame, waterLevel) + 0.002}
        sizeX={frame.sizeX}
        sizeZ={frame.sizeZ}
        fogNear={span * 0.55}
        fogFar={span * 1.5}
        scale={1.2}
        opacity={xray ? 0.06 : 0.3}
        edgeFade={0.18}
      />
      {strength > 0 && (
        <Plume
          position={[sx, sy, sz]}
          height={(plumeM * frame.exag) / frame.unitM}
          drift={driftVector(volcano.latest?.plumeText)}
          strength={strength}
          ash={/ash|abo/i.test(volcano.latest?.plumeText ?? "")}
        />
      )}
      {glow > 0 && <CraterGlow position={[sx, sy + 0.02, sz]} level={glow} />}
      {detail && <Hypocenters quakes={detail.quakes} terrain={terrain} frame={frame} now={now} visible={xray} onHover={onQuake} />}
      {xray && (
        <group>
          <Line points={[[layout.depthX, 0, layout.depthZ], [layout.depthX, dy(10), layout.depthZ]]} color="#9c9c9c" lineWidth={1} transparent opacity={0.5} />
          {DEPTH_TICKS.map((km) => (
            <Line key={km} points={[[layout.depthX - 0.25, dy(km), layout.depthZ], [layout.depthX + 0.25, dy(km), layout.depthZ]]}
              color="#9c9c9c" lineWidth={1} transparent opacity={0.5} />
          ))}
        </group>
      )}
      <HudProbe terrain={terrain} frame={frame} />
      <DynamicClip />
      <LabelProjector anchors={anchors} refs={refs} />
    </>
  );
}

export function VolcanoScene(props: Props) {
  const { volcano, xray } = props;
  const [terrain, setTerrain] = useState<Terrain | null>(null);
  const [quake, setQuake] = useState<{ q: Quake; x: number; y: number } | null>(null);
  const refs = useLabelRefs();
  useEffect(() => {
    setTerrain(null);
    loadTerrain(volcano.slug).then(setTerrain);
  }, [volcano.slug]);
  const layout = useLayout(terrain, volcano);
  const exag = useMemo<Exag>(() => ({ land: layout?.frame.exag ?? 1, sea: layout?.frame.exag ?? 1, unitM: 1000 }), [layout]);
  const controls = useRef<CameraControls | null>(null);

  const anchors = useMemo<LabelAnchor[]>(() => {
    if (!layout) return [];
    const { sx, sy, sz, frame } = layout;
    const a: LabelAnchor[] = [
      { id: "summit", pos: [sx, sy + 0.45, sz] },
      { id: "north", pos: [0, 0.5, -frame.sizeZ / 2 + 1] },
    ];
    if (volcano.pdzKm) a.push({ id: "pdz", pos: [sx, 0.4, sz - volcano.pdzKm] }); // far (north) side of the ring
    for (const km of DEPTH_TICKS) a.push({ id: `d${km}`, pos: [layout.depthX + 0.35, layout.depthY(km), layout.depthZ] });
    return a;
  }, [layout, volcano.pdzKm]);

  return (
    <>
      <Canvas
        dpr={GFX.dpr}
        camera={{ fov: 34, near: 0.01, far: 600, position: [30, 30, 30] }}
        gl={{ antialias: false, powerPreference: "high-performance" }}
      >
        <color attach="background" args={["#07080a"]} />
        <ExagContext.Provider value={exag}>
          {terrain && layout && (
            <Scene {...props} terrain={terrain} layout={layout} refs={refs} anchors={anchors} exag={exag} controlsOut={controls}
              onQuake={(q, x, y) => setQuake(q ? { q, x: x ?? 0, y: y ?? 0 } : null)} />
          )}
        </ExagContext.Provider>
        {!NOFX && (
          <EffectComposer multisampling={GFX.msaa} frameBufferType={THREE.UnsignedByteType}>
            <Bloom mipmapBlur intensity={0.9} luminanceThreshold={0.92} luminanceSmoothing={0.05} />
            <Vignette eskil={false} offset={0.2} darkness={0.8} />
            <SMAA />
          </EffectComposer>
        )}
      </Canvas>
      {layout && (
        <div className="labels-layer local">
          <div ref={labelRef(refs, "summit")} className="label-anchor">
            <div className="scene-tag summit-label"><span className="mono">{Math.round(layout.summit.e).toLocaleString()} m</span></div>
          </div>
          <div ref={labelRef(refs, "north")} className="label-anchor">
            <div className="scene-tag north mono">N</div>
          </div>
          {volcano.pdzKm && (
            <div ref={labelRef(refs, "pdz")} className="label-anchor">
              <div className="scene-tag pdz-label mono" style={{ opacity: xray ? 0 : 1 }}>{volcano.pdzKm} km danger zone</div>
            </div>
          )}
          {DEPTH_TICKS.map((km) => (
            <div key={km} ref={labelRef(refs, `d${km}`)} className="label-anchor">
              <span className="scene-tag right mono depth-tick" style={{ opacity: xray ? 1 : 0 }}>{km === 0 ? "sea level" : `${km} km`}</span>
            </div>
          ))}
          <div className="imagery-credit">{IMAGERY.attribution} · Elevation: AWS Terrain Tiles</div>

          {quake && xray && (
            <div className="tooltip" style={{ left: quake.x + 14, top: quake.y - 20 }}>
              <div className="mono" style={{ fontSize: 11, color: "var(--ink-2)" }}>{quake.q.t} PHT</div>
              <div>{quake.q.type || "Volcanic"} earthquake · M{fmtNum(quake.q.mag, 1)}</div>
              <div className="muted">Depth {fmtNum(quake.q.depth, 1)} km</div>
            </div>
          )}
        </div>
      )}
    </>
  );
}
