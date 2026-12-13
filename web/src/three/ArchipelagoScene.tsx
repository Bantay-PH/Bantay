import { CameraControls } from "@react-three/drei";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { Bloom, EffectComposer, SMAA, Vignette } from "@react-three/postprocessing";
import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import type { AftershockOutlook, QuakeCatalog, VolcanoSummary } from "../lib/data";
import type { ActiveStorm, FloodWatch } from "../lib/hazards";
import { RainLayer } from "./RainLayer";
import { FireDots } from "./AirLayer";
import type { FirePoint } from "../lib/air";
import { stormInfo } from "../lib/hazards";
import { MapContext, type MapCtx } from "./MapStage";
import { ActiveStorms, windColor } from "./TyphoonTracks";
import { EMBER, NEUTRAL, alertColor, bandColor, magColor } from "../lib/data";
import { lonLatToUV, makeFrame, sampleElevation, type Terrain, loadTerrain } from "../lib/terrain";
import { Beacon } from "./Beacon";
import { ExagContext, contourFor, overviewExag, type Exag } from "./exag";
import { GFX, IS_PHONE, mapTouch } from "../lib/device";
import { DynamicClip } from "./DynamicClip";
import { fitView } from "./fit";
import { GroundAnchor } from "./GroundAnchor";
import { HudProbe } from "./HudProbe";
import { LabelProjector, labelRef, useLabelRefs, type LabelAnchor, type LabelRefs } from "./ScreenLabels";
import { SeaBeyond } from "./SeaBeyond";
import { TerrainMesh } from "./TerrainMesh";
import { overviewEdge } from "./seaEdge";
import { IMAGERY, TiledTerrain } from "./tiles/TiledTerrain";
import { t } from "../lib/i18n";

const NOFX = typeof window !== "undefined" && new URLSearchParams(window.location.search).has("nofx");

export interface Layers { volcanoes: boolean; quakes: boolean; typhoons: boolean; floods: boolean; air: boolean }

/* Keys shared with the side panel: a volcano slug, `q:<sequence id>` or `t:<storm id>`. */
interface Props {
  layers: Layers;
  /** PHIVOLCS catalog, for the aftershocks of active sequences */
  quakeCatalog: QuakeCatalog | null;
  /** active aftershock sequences */
  sequences: AftershockOutlook[];
  /** active tropical cyclones (GDACS) */
  storms: ActiveStorm[];
  /** forecast rain for the floods layer, and the provinces under watch (keys `f:<province>`) */
  rain?: FloodWatch | null;
  floodSpots?: { key: string; lat: number; lon: number }[];
  /** fires seen from space in the last day, for the air layer */
  fires?: FirePoint[] | null;
  volcanoes: VolcanoSummary[];
  hovered: string | null;
  focused: string | null;
  onHover: (key: string | null) => void;
  onSelect: (key: string) => void;
  /** what the visitor just came back from: open zoomed in on it, then fly out */
  returnFrom?: string | null;
}

const UNIT_M = 10_000; // 10 km per scene unit
const beamHeight = (v: VolcanoSummary) => (v.monitored ? 1.6 + (v.risk.score / 100) * 15 : 0.9);
const seqHeight = (s: AftershockOutlook) => 2.5 + Math.max(0, s.mag - 6) * 4;
const STORM_HEIGHT = 6;
type V3 = [number, number, number];
const HOME: { pos: V3; target: V3 } = { pos: [16, 132, 168], target: [-12, 0, 20] };
const PHONE_MAX_DISTANCE = 520;
const look = (c: CameraControls, h: { pos: V3; target: V3 }, animate: boolean) =>
  c.setLookAt(h.pos[0], h.pos[1], h.pos[2], h.target[0], h.target[1], h.target[2], animate);

function usePoints(terrain: Terrain | null, volcanoes: VolcanoSummary[]) {
  return useMemo(() => {
    if (!terrain) return { frame: null, points: [] as { v: VolcanoSummary; x: number; z: number; elev: number }[] };
    const frame = makeFrame(terrain, UNIT_M, 14, 3);
    const points = volcanoes.map((v) => {
      const [u, w] = lonLatToUV(terrain, v.lon, v.lat);
      return { v, x: (u - 0.5) * frame.sizeX, z: (w - 0.5) * frame.sizeZ, elev: Math.max(sampleElevation(terrain, u, w), v.elevation * 0.9) };
    });
    return { frame, points };
  }, [terrain, volcanoes]);
}

function Scene({ terrain, volcanoes, hovered, focused, onHover, onSelect, refs, exag, controlsOut, homeOut, returnFrom, layers, quakeCatalog, sequences, storms, rain, floodSpots, fires }: Props & {
  terrain: Terrain; refs: LabelRefs; exag: Exag; controlsOut: React.RefObject<CameraControls | null>;
  homeOut: React.RefObject<{ pos: V3; target: V3 } | null>;
}) {
  const { frame, points } = usePoints(terrain, volcanoes);
  const place = useMemo(() => (lon: number, lat: number) => {
    if (!frame) return { x: 0, z: 0, elev: 0 };
    const [u, w] = lonLatToUV(terrain, lon, lat);
    return { x: (u - 0.5) * frame.sizeX, z: (w - 0.5) * frame.sizeZ, elev: Math.max(sampleElevation(terrain, u, w), 0) };
  }, [terrain, frame]);
  // On a phone the hazard sheet covers the lower part of the screen: frame the
  // whole archipelago in the strip above it.
  const phoneHome = (): { pos: V3; target: V3 } => {
    const corners = [[116.9, 4.6], [126.6, 4.6], [126.6, 21.1], [116.9, 21.1]].map(([lo, la]) => { const p = place(lo, la); return new THREE.Vector3(p.x, 0, p.z); });
    const v = fitView(camera as THREE.PerspectiveCamera, size, corners, {
      tilt: THREE.MathUtils.degToRad(24), azimuth: THREE.MathUtils.degToRad(6), maxDistance: PHONE_MAX_DISTANCE,
      padding: { top: 64, bottom: size.height * 0.44 + 8, left: 6, right: 6 },
    });
    return { pos: [v.pos.x, v.pos.y, v.pos.z], target: [v.target.x, 0, v.target.z] };
  };
  const seqPts = useMemo(() => sequences.map((s) => ({ s, key: `q:${s.id}`, ...place(s.lon, s.lat) })), [sequences, place]);
  const stormPts = useMemo(() => storms.map((a) => ({ a, key: `t:${a.id}`, ...place(a.lon, a.lat) })), [storms, place]);
  /** Close-up camera for any focus key: volcanoes tight, sequences framing their aftershock zone, storms wider. */
  const closeUp = useMemo(() => (key: string): [number, number, number, number, number, number] | null => {
    const v = points.find((q) => q.v.slug === key);
    if (v) return [v.x + 3.2, 6.5, v.z + 9, v.x, 0.5, v.z];
    const q = seqPts.find((p) => p.key === key);
    if (q) { const d = Math.max(4, ((q.s.radiusKm ?? 60) * 1000) / UNIT_M) * 1.9; return [q.x + d * 0.3, d * 0.75, q.z + d * 0.75, q.x, 0, q.z]; }
    const t = stormPts.find((p) => p.key === key);
    if (t) return [t.x + 9, 26, t.z + 30, t.x, 0, t.z];
    const f = floodSpots?.find((p) => p.key === key);
    if (f) { const p = place(f.lon, f.lat); return [p.x + 5, 17, p.z + 20, p.x, 0, p.z]; }
    return null;
  }, [points, seqPts, stormPts, floodSpots, place]);
  const controls = useRef<CameraControls>(null);
  const idle = useRef(true);
  const idleTimer = useRef<number | undefined>(undefined);
  const [tilesReady, setTilesReady] = useState(false);
  const size = useThree((s) => s.size);
  const narrow = size.width < 720;
  const { camera, raycaster, pointer, gl } = useThree();

  const opened = useRef(false);
  useEffect(() => {
    const c = controls.current;
    if (!c || !points.length) return;
    controlsOut.current = c;
    c.dollyToCursor = true;
    mapTouch(c);
    const home = narrow ? phoneHome() : HOME;
    homeOut.current = home;
    if (!opened.current) {
      opened.current = true;
      const back = returnFrom ? closeUp(returnFrom) : null;
      if (back) {
        // Reverse of the fly-in: start at the close-up, pull back out.
        idle.current = false;
        c.setLookAt(...back, false);
        c.smoothTime = 1.5;
        look(c, home, true);
        window.setTimeout(() => (idle.current = true), 4000);
        return;
      }
      c.setLookAt(36, 230, 230, -12, 0, 14, false);
      c.smoothTime = 1.8;
    }
    look(c, home, true);
  }, [narrow, controlsOut, points, returnFrom, closeUp]); // eslint-disable-line react-hooks/exhaustive-deps

  // Double-click anywhere: fly in towards that spot.
  useEffect(() => {
    const el = gl.domElement;
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    const hit = new THREE.Vector3();
    const onDbl = () => {
      const c = controls.current;
      if (!c) return;
      raycaster.setFromCamera(pointer, camera);
      if (!raycaster.ray.intersectPlane(plane, hit)) return;
      idle.current = false;
      c.smoothTime = 0.7;
      const d = Math.max(c.distance * 0.35, 2);
      const dir = new THREE.Vector3().subVectors(camera.position, c.getTarget(new THREE.Vector3())).normalize();
      c.setLookAt(hit.x + dir.x * d, hit.y + dir.y * d, hit.z + dir.z * d, hit.x, hit.y, hit.z, true);
    };
    el.addEventListener("dblclick", onDbl);
    return () => el.removeEventListener("dblclick", onDbl);
  }, [gl, camera, raycaster, pointer]);

  useEffect(() => {
    const c = controls.current;
    if (!c || !focused) return;
    const p = closeUp(focused);
    if (!p) return;
    idle.current = false;
    c.smoothTime = 0.55;
    c.setLookAt(...p, true);
  }, [focused, closeUp]);

  useFrame((_, dt) => {
    const c = controls.current;
    if (!c) return;
    void dt; // no idle auto-orbit: a drifting camera makes fine coastline detail shimmer
    Object.assign(exag, overviewExag(c.distance));
  });

  const wake = () => {
    idle.current = false;
    window.clearTimeout(idleTimer.current);
    idleTimer.current = window.setTimeout(() => (idle.current = true), 15000);
  };

  const anchors: LabelAnchor[] = useMemo(() => {
    const a: LabelAnchor[] = points.map(({ v, x, z, elev }) => ({ id: v.slug, pos: [x, 0, z], elevM: elev, lift: beamHeight(v) + 0.6, scaleLift: true }));
    seqPts.forEach((q) => a.push({ id: q.key, pos: [q.x, 0, q.z], elevM: q.elev, lift: seqHeight(q.s) + 0.6, scaleLift: true }));
    stormPts.forEach((t) => a.push({ id: t.key, pos: [t.x, 0, t.z], elevM: 0, lift: STORM_HEIGHT + 0.6, scaleLift: true }));
    return a;
  }, [points, seqPts, stormPts]);

  const terrainUniforms = useRef<Record<string, THREE.IUniform> | null>(null);
  const mapCtx = useMemo<MapCtx | null>(() => frame ? ({
    terrain, frame, exag, terrainUniforms,
    project: (lon: number, lat: number) => {
      const [u, w] = lonLatToUV(terrain, lon, lat);
      return { x: (u - 0.5) * frame.sizeX, z: (w - 0.5) * frame.sizeZ, elev: Math.max(sampleElevation(terrain, u, w), 0) };
    },
  }) : null, [terrain, frame, exag]);

  if (!frame || !mapCtx) return null;
  return (
    <MapContext.Provider value={mapCtx}>
      {layers.typhoons && storms.length > 0 && (
        <ActiveStorms storms={storms} hovered={hovered} focused={focused} onHover={onHover} onSelect={onSelect} />
      )}
      <CameraControls ref={controls} minDistance={0.25} maxDistance={IS_PHONE ? PHONE_MAX_DISTANCE : 320} maxPolarAngle={Math.PI * 0.45} dollySpeed={0.8} onStart={wake} />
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
        imagery /* the home map is always satellite */
        onReady={() => setTilesReady(true)}
        uniformsOut={terrainUniforms}
      />
      <SeaBeyond frame={frame} terrainUniforms={terrainUniforms} />
      {layers.quakes && seqPts.map((q) => (
        <group key={q.key}>
          {quakeCatalog && <Aftershocks seq={q.s} catalog={quakeCatalog} place={place} dimmed={!!focused && focused !== q.key} />}
          <GroundAnchor x={q.x} z={q.z} elevM={q.elev} scaleWithDistance={{ ref: 120, min: 0.05, max: 1 }}>
            <Beacon position={[0, 0, 0]} color={magColor(q.s.mag)} height={seqHeight(q.s)} width={0.55} intensity={0.9}
              highlighted={hovered === q.key || focused === q.key} dimmed={!!focused && focused !== q.key}
              onPointerOver={() => onHover(q.key)} onPointerOut={() => onHover(null)} onClick={() => onSelect(q.key)} />
          </GroundAnchor>
        </group>
      ))}
      {layers.volcanoes && points.map(({ v, x, z, elev }) => (
        <GroundAnchor key={v.slug} x={x} z={z} elevM={elev} scaleWithDistance={{ ref: 120, min: 0.05, max: 1 }}>
          <Beacon
            position={[0, 0, 0]}
            color={v.monitored ? bandColor(v.risk.bandIndex) : NEUTRAL}
            height={beamHeight(v)}
            width={v.monitored ? 0.55 : 0.32}
            intensity={v.monitored ? 0.6 + (v.risk.score / 100) * 0.4 : 0.45}
            highlighted={hovered === v.slug || focused === v.slug}
            dimmed={!!focused && focused !== v.slug}
            onPointerOver={() => onHover(v.slug)}
            onPointerOut={() => onHover(null)}
            onClick={() => onSelect(v.slug)}
          />
        </GroundAnchor>
      ))}
      <HudProbe terrain={terrain} frame={frame} />
      {rain && <RainLayer watch={rain} on={layers.floods} from="heavy" dim={0.12} />}
      {fires && <FireDots points={fires} on={layers.air} />}
      <DynamicClip />
      <LabelProjector anchors={anchors} refs={refs} />
    </MapContext.Provider>
  );
}

export function ArchipelagoScene(props: Props) {
  const [terrain, setTerrain] = useState<Terrain | null>(null);
  const refs = useLabelRefs();
  const exag = useMemo<Exag>(() => ({ land: 14, sea: 3.5, unitM: UNIT_M }), []);
  const controls = useRef<CameraControls | null>(null);
  const homeView = useRef<{ pos: V3; target: V3 } | null>(null);
  useEffect(() => {
    loadTerrain("overview").then(setTerrain);
  }, []);
  const { volcanoes, hovered, focused, onSelect } = props;
  const reset = () => {
    const c = controls.current;
    if (!c) return;
    c.smoothTime = 1.0;
    look(c, homeView.current ?? HOME, true);
  };
  return (
    <>
      <Canvas
        dpr={GFX.dpr}
        camera={{ fov: 36, near: 0.05, far: 2000, position: [36, 230, 230] }}
        gl={{ antialias: false, powerPreference: "high-performance" }}
        style={{ position: "fixed", inset: 0 }}
        onPointerMissed={() => props.onHover(null)}
      >
        <color attach="background" args={["#07080a"]} />
        <ExagContext.Provider value={exag}>
          {terrain && <Scene terrain={terrain} refs={refs} exag={exag} controlsOut={controls} homeOut={homeView} {...props} />}
        </ExagContext.Provider>
        {!NOFX && (
          <EffectComposer multisampling={GFX.msaa} frameBufferType={THREE.UnsignedByteType}>
            <Bloom mipmapBlur intensity={1.0} luminanceThreshold={0.92} luminanceSmoothing={0.05} />
            <Vignette eskil={false} offset={0.18} darkness={0.85} />
            <SMAA />
          </EffectComposer>
        )}
      </Canvas>
      <div className="labels-layer">
        {terrain &&
          volcanoes.map((v) => {
            const show = props.layers.volcanoes && !focused && (v.monitored || hovered === v.slug);
            return (
              <div key={v.slug} ref={labelRef(refs, v.slug)} className="label-anchor">
                <button
                  className={`map-label ${hovered === v.slug ? "on" : ""} ${show ? "" : "hidden"}`}
                  onClick={() => onSelect(v.slug)}
                  onPointerEnter={() => props.onHover(v.slug)}
                  onPointerLeave={() => props.onHover(null)}
                  tabIndex={-1}
                >
                  <span>{v.name}</span>
                  {v.alert && (
                    <b style={{ background: alertColor(v.alert.level), color: v.alert.level >= 3 ? "#0b0b0b" : "#fff" }}>{v.alert.level}</b>
                  )}
                </button>
              </div>
            );
          })}
      </div>
      <div className="labels-layer">
        {terrain && props.sequences.map((s) => {
          const key = `q:${s.id}`;
          const show = props.layers.quakes && !focused;
          return (
            <div key={key} ref={labelRef(refs, key)} className="label-anchor">
              <button className={`map-label ${hovered === key ? "on" : ""} ${show ? "" : "hidden"}`} onClick={() => onSelect(key)}
                onPointerEnter={() => props.onHover(key)} onPointerLeave={() => props.onHover(null)} tabIndex={-1}>
                <span>{s.near?.province ?? t("Aftershock sequence")}</span>
                <small>{new Date(s.time).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "Asia/Manila" })}</small>
                <b className="wide" style={{ background: magColor(s.mag), color: s.mag >= 7 ? "#0b0b0b" : "#fff" }}>M{s.mag.toFixed(1)}</b>
              </button>
            </div>
          );
        })}
        {terrain && props.storms.map((a) => {
          const key = `t:${a.id}`;
          const info = stormInfo(a);
          const show = props.layers.typhoons && !focused;
          return (
            <div key={key} ref={labelRef(refs, key)} className="label-anchor">
              <button className={`map-label ${hovered === key ? "on" : ""} ${show ? "" : "hidden"}`} onClick={() => onSelect(key)}
                onPointerEnter={() => props.onHover(key)} onPointerLeave={() => props.onHover(null)} tabIndex={-1}>
                <span>{a.name}</span>
                <b className="wide" style={{ background: windColor(info.windKt), color: (info.windKt ?? 0) >= 100 ? "#0b0b0b" : "#fff" }}>{info.cat?.code ?? "TC"}</b>
              </button>
            </div>
          );
        })}
      </div>
      <button className="btn map-reset" onClick={reset}>{t("⟲ Reset view")}</button>
      <div className="map-tools">
        <span className="faint">{t("Scroll to zoom toward the cursor · double-click to fly in · right-drag to pan")}</span>
      </div>
      <div className="imagery-credit map-credit">{IMAGERY.attribution} · {t("Elevation: AWS Terrain Tiles")}</div>
    </>
  );
}

/* M3+ aftershocks of an active sequence: within its zone, since the mainshock.
   Newer events are brighter, so the decay of the sequence is visible. */
function Aftershocks({ seq, catalog, place, dimmed }: {
  seq: AftershockOutlook; catalog: QuakeCatalog; place: (lon: number, lat: number) => { x: number; z: number; elev: number }; dimmed: boolean;
}) {
  const mat = useRef<THREE.ShaderMaterial>(null);
  const geom = useMemo(() => {
    const t0 = (Date.parse(seq.time) - Date.parse(catalog.epoch)) / 86400e3;
    const now = catalog.t[catalog.count - 1];
    const r = seq.radiusKm ?? 60;
    const k = Math.cos((seq.lat * Math.PI) / 180) * 111.32;
    const pos: number[] = [], size: number[] = [], age: number[] = [];
    for (let i = 0; i < catalog.count; i++) {
      if (catalog.t[i] <= t0 || catalog.mag[i] < 3) continue;
      const dx = (catalog.lon[i] - seq.lon) * k, dy = (catalog.lat[i] - seq.lat) * 110.57;
      if (dx * dx + dy * dy > r * r) continue;
      const p = place(catalog.lon[i], catalog.lat[i]);
      pos.push(p.x, 0.12, p.z);
      size.push(2 + (catalog.mag[i] - 3) * 2.6);
      age.push(Math.min(1, (now - catalog.t[i]) / Math.max(30, now - t0)));
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute("size", new THREE.Float32BufferAttribute(size, 1));
    g.setAttribute("age", new THREE.Float32BufferAttribute(age, 1));
    return g;
  }, [seq, catalog, place]);
  useEffect(() => () => geom.dispose(), [geom]);
  const uniforms = useMemo(() => ({ uColor: { value: new THREE.Color(EMBER[3]) }, uOld: { value: new THREE.Color(EMBER[0]) }, uDim: { value: 1 } }), []);
  useFrame(() => { if (mat.current) mat.current.uniforms.uDim.value += ((dimmed ? 0.25 : 1) - mat.current.uniforms.uDim.value) * 0.1; });
  return (
    <points geometry={geom} renderOrder={4}>
      <shaderMaterial ref={mat} transparent depthTest={false} depthWrite={false} uniforms={uniforms}
        vertexShader={`attribute float size; attribute float age; varying float vAge;
          void main() { vAge = age; vec4 mv = modelViewMatrix * vec4(position, 1.0); gl_Position = projectionMatrix * mv;
            gl_PointSize = size * clamp(40.0 / -mv.z, 0.7, 2.2); }`}
        fragmentShader={`uniform vec3 uColor; uniform vec3 uOld; uniform float uDim; varying float vAge;
          void main() { float d = length(gl_PointCoord - 0.5); if (d > 0.5) discard;
            float a = (1.0 - smoothstep(0.32, 0.5, d)) * mix(0.95, 0.35, vAge) * uDim;
            gl_FragColor = vec4(mix(uColor, uOld, vAge), a); }`} />
    </points>
  );
}
