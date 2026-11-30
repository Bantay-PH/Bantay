import { CameraControls, Line } from "@react-three/drei";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { Bloom, EffectComposer, SMAA, Vignette } from "@react-three/postprocessing";
import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import type { AftershockOutlook, FaultCollection, QuakeCatalog } from "../lib/data";
import { DEPTH_RAMP, DEPTH_STOPS, EMBER } from "../lib/data";
import { GFX, IS_PHONE, mapTouch } from "../lib/device";
import { loadTerrain, lonLatToScene, lonLatToUV, makeFrame, sampleElevation, type SceneFrame, type Terrain } from "../lib/terrain";
import { Beacon } from "./Beacon";
import { ExagContext, contourFor, overviewExag, useExag, type Exag } from "./exag";
import { DynamicClip } from "./DynamicClip";
import { GroundAnchor } from "./GroundAnchor";
import { HudProbe } from "./HudProbe";
import { TiledTerrain } from "./tiles/TiledTerrain";
import { RING_LEVELS, ShakingRings } from "./ShakingRings";
import { MMI_LABEL, ROMAN, radiusFor } from "../lib/shaking";
import { LabelProjector, labelRef, useLabelRefs, type LabelAnchor } from "./ScreenLabels";
import { TerrainMesh } from "./TerrainMesh";

const UNIT_M = 10_000;   // 10 km per scene unit (same frame as the archipelago map)
const DEPTH_EXAG = 1.0;  // hypocentres at true depth

export interface QuakeTarget { lat: number; lon: number; depth: number; mag: number }

interface Props {
  focus?: QuakeTarget | null;
  catalog: QuakeCatalog | null;
  faults: FaultCollection | null;
  live: AftershockOutlook[];
  windowDays: number;
  minMag: number;
  showFaults: boolean;
  xray: boolean;
  /** a place carried over from the area lookup, marked on the map */
  place?: { lat: number; lon: number; name: string } | null;
}

const vertex = /* glsl */ `
  attribute float aMag;
  attribute float aT;
  attribute float aDepth;
  uniform float uNow;
  uniform float uWindow;
  uniform float uMinMag;
  uniform float uPixelRatio;
  uniform float uTime;
  uniform vec3 uRamp[5];
  uniform float uStops[5];
  uniform vec3 uRecent;
  uniform float uSizeMul;
  varying vec3 vColor;
  varying float vAlpha;
  vec3 depthColor(float d) {
    if (d <= uStops[0]) return uRamp[0];
    for (int i = 0; i < 4; i++) {
      if (d <= uStops[i + 1]) return mix(uRamp[i], uRamp[i + 1], (d - uStops[i]) / (uStops[i + 1] - uStops[i]));
    }
    return uRamp[4];
  }
  void main() {
    float age = uNow - aT;
    bool on = age <= uWindow && aMag >= uMinMag;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mv;
    float recent = 1.0 - smoothstep(0.0, 7.0, age);
    float pulse = recent * (0.6 + 0.4 * sin(uTime * 3.0 + aT * 13.0));
    float size = 0.9 * uSizeMul * pow(1.75, aMag - 2.5) * (1.0 + pulse * 0.8);
    // taper growth up close so a zoomed-in view doesn't fill with blobs
    float atten = 210.0 / -mv.z;
    atten = atten > 3.0 ? 3.0 + log(atten - 2.0) : atten;
    gl_PointSize = on ? clamp(size * uPixelRatio * atten, 1.0, 16.0 * uPixelRatio) : 0.0;
    vColor = mix(depthColor(aDepth), uRecent * 1.8, recent);
    vAlpha = on ? (0.55 + 0.4 * smoothstep(3.0, 6.0, aMag)) : 0.0;
  }
`;

const fragment = /* glsl */ `
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    vec2 c = gl_PointCoord - 0.5;
    float d = length(c);
    if (d > 0.5 || vAlpha <= 0.0) discard;
    float soft = smoothstep(0.5, 0.32, d);
    gl_FragColor = vec4(vColor, vAlpha * soft);
    #include <colorspace_fragment>
  }
`;

export interface PickedQuake { index: number; lat: number; lon: number; depth: number; mag: number; time: string }

export function Hypocenters({ catalog, terrain, frame, windowDays, minMag, surface = false, onPick }: {
  catalog: QuakeCatalog; terrain: Terrain; frame: SceneFrame; windowDays: number; minMag: number;
  /** draw epicentres on top of the map instead of hypocentres at depth */
  surface?: boolean;
  /** called with the visible earthquake nearest the click */
  onPick?: (q: PickedQuake) => void;
}) {
  const { raycaster, camera } = useThree();
  const geometry = useMemo(() => {
    const n = catalog.count;
    const pos = new Float32Array(n * 3);
    const mag = new Float32Array(n);
    const t = new Float32Array(n);
    const dep = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const [u, v] = lonLatToUV(terrain, catalog.lon[i], catalog.lat[i]);
      pos[i * 3] = (u - 0.5) * frame.sizeX;
      pos[i * 3 + 1] = surface ? 0.05 : (-catalog.depth[i] * 1000 * DEPTH_EXAG) / frame.unitM;
      pos[i * 3 + 2] = (v - 0.5) * frame.sizeZ;
      mag[i] = catalog.mag[i];
      t[i] = catalog.t[i];
      dep[i] = catalog.depth[i];
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    g.setAttribute("aMag", new THREE.BufferAttribute(mag, 1));
    g.setAttribute("aT", new THREE.BufferAttribute(t, 1));
    g.setAttribute("aDepth", new THREE.BufferAttribute(dep, 1));
    g.computeBoundingSphere();
    return g;
  }, [catalog, terrain, frame, surface]);

  const now = catalog.t[catalog.t.length - 1] ?? 0;
  const mat = useMemo(
    () =>
      new THREE.ShaderMaterial({
        vertexShader: vertex,
        fragmentShader: fragment,
        transparent: true,
        depthWrite: false,
        depthTest: !surface,
        uniforms: {
          uNow: { value: now },
          uWindow: { value: windowDays },
          uMinMag: { value: minMag },
          uPixelRatio: { value: Math.min(window.devicePixelRatio, 2) },
          uTime: { value: 0 },
          uRamp: { value: DEPTH_RAMP.map((c) => new THREE.Color(c)) },
          uStops: { value: DEPTH_STOPS },
          uRecent: { value: new THREE.Color(EMBER[4]) },
          uSizeMul: { value: surface ? 2.4 : 1 },
        },
      }),
    [now, surface], // eslint-disable-line react-hooks/exhaustive-deps
  );
  useEffect(() => () => geometry.dispose(), [geometry]);
  useFrame((s) => {
    mat.uniforms.uTime.value = s.clock.elapsedTime;
    mat.uniforms.uWindow.value = windowDays;
    mat.uniforms.uMinMag.value = minMag;
    if (onPick) raycaster.params.Points = { threshold: Math.max(0.02, camera.position.length() * 0.006) };
  });
  const visible = (i: number) => now - catalog.t[i] <= windowDays && catalog.mag[i] >= minMag;
  const pick = (e: { intersections: { object: unknown; index?: number; distanceToRay?: number }[]; stopPropagation: () => void }) => {
    if (!onPick) return;
    let best: { i: number; d: number } | null = null;
    for (const h of e.intersections) {
      if (h.index == null || !visible(h.index)) continue;
      const d = (h.distanceToRay ?? 0) - catalog.mag[h.index] * 0.01; // prefer larger quakes when close
      if (!best || d < best.d) best = { i: h.index, d };
    }
    if (!best) return;
    e.stopPropagation();
    const i = best.i;
    const t = new Date(new Date(catalog.epoch).getTime() + catalog.t[i] * 86400000);
    onPick({ index: i, lat: catalog.lat[i], lon: catalog.lon[i], depth: catalog.depth[i], mag: catalog.mag[i], time: t.toISOString() });
  };
  return (
    <points
      geometry={geometry}
      material={mat}
      renderOrder={surface ? 5 : 2}
      onClick={onPick ? pick : undefined}
      onPointerOver={onPick ? () => (document.body.style.cursor = "pointer") : undefined}
      onPointerOut={onPick ? () => (document.body.style.cursor = "") : undefined}
    />
  );
}

const faultVertex = /* glsl */ `
  attribute float elev;
  uniform float uExag;
  uniform float uUnit;
  uniform float uLift;
  void main() {
    vec3 p = position;
    p.y = max(elev, 0.0) * uExag / uUnit + uLift;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
  }
`;
const faultFragment = /* glsl */ `
  uniform vec3 uColor;
  uniform float uOpacity;
  void main() {
    gl_FragColor = vec4(uColor, uOpacity);
    #include <colorspace_fragment>
  }
`;

function Faults({ faults, terrain, frame }: { faults: FaultCollection; terrain: Terrain; frame: SceneFrame }) {
  const exag = useExag();
  const { camera } = useThree();
  const geometry = useMemo(() => {
    const pts: number[] = [];
    const el: number[] = [];
    for (const f of faults.features) {
      const c = f.geometry.coordinates;
      for (let i = 0; i < c.length - 1; i++) {
        const inside = [c[i], c[i + 1]].every(([lon, lat]) => {
          const [u, v] = lonLatToUV(terrain, lon, lat);
          return u > 0.02 && u < 0.98 && v > 0.02 && v < 0.98;
        });
        if (!inside) continue; // clip to the map so lines don't trail off into the void
        for (const [lon, lat] of [c[i], c[i + 1]]) {
          const [u, v] = lonLatToUV(terrain, lon, lat);
          pts.push((u - 0.5) * frame.sizeX, 0, (v - 0.5) * frame.sizeZ);
          el.push(sampleElevation(terrain, u, v));
        }
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
    g.setAttribute("elev", new THREE.Float32BufferAttribute(el, 1));
    return g;
  }, [faults, terrain, frame]);
  const mat = useMemo(
    () => new THREE.ShaderMaterial({
      vertexShader: faultVertex, fragmentShader: faultFragment, transparent: true, depthWrite: false,
      uniforms: { uExag: { value: 1 }, uUnit: { value: frame.unitM }, uLift: { value: 0.05 },
                  uColor: { value: new THREE.Color(EMBER[2]) }, uOpacity: { value: 0.6 } },
    }),
    [frame.unitM],
  );
  useFrame(() => {
    mat.uniforms.uExag.value = exag.land;
    mat.uniforms.uLift.value = Math.max(0.002, camera.position.y * 0.004);
  });
  return <lineSegments geometry={geometry} material={mat} renderOrder={3} />;
}

function Scene({ terrain, catalog, faults, live, windowDays, minMag, showFaults, xray, refs, anchors, exag, controlsOut, focus, place }: Props & {
  terrain: Terrain; refs: ReturnType<typeof useLabelRefs>; anchors: LabelAnchor[]; exag: Exag;
  controlsOut: React.RefObject<CameraControls | null>;
}) {
  const frame = useMemo(() => makeFrame(terrain, UNIT_M, 14, 3), [terrain]);
  const focusPos = useMemo<[number, number, number] | null>(() => {
    if (!focus) return null;
    const [u, v] = lonLatToUV(terrain, focus.lon, focus.lat);
    return [(u - 0.5) * frame.sizeX, (-focus.depth * 1000 * DEPTH_EXAG) / UNIT_M, (v - 0.5) * frame.sizeZ];
  }, [focus, terrain, frame]);
  const controls = useRef<CameraControls>(null);
  const idle = useRef(true);
  const timer = useRef<number | undefined>(undefined);
  const [tilesReady, setTilesReady] = useState(false);
  const { camera, raycaster, pointer, gl } = useThree();

  const opened = useRef(false);
  useEffect(() => {
    const c = controls.current;
    if (!c) return;
    controlsOut.current = c;
    c.dollyToCursor = true;
    mapTouch(c);
    if (!opened.current) {
      opened.current = true;
      c.setLookAt(90, 90, 300, 0, -25, 0, false);
    }
    c.smoothTime = 1.4;
    if (focusPos && focus) {
      const [x, y, z] = focusPos;
      if (xray) {
        // oblique view of the hypocentre at depth
        c.setLookAt(x + 4.5, Math.max(2.5, -y * 0.4 + 2), z + 9, x, y * 0.6, z, true);
      } else {
        // surface view framing the estimated "moderate shaking" (V) zone
        // framed to the free space between the two side panels, not the full width
        const r = Math.max(radiusFor(focus.mag, focus.depth, 5) / 10, 3);
        const d = r * 3.5 * (IS_PHONE ? 1.3 : 1); // portrait phones: a little wider so the outer ring fits
        c.setLookAt(x + d * 0.25, d * 0.75, z + d * 0.62, x, 0, z, true);
      }
    } else if (xray) c.setLookAt(62, 38, 232, 0, -28, -4, true);
    else c.setLookAt(16, 132, 168, -12, 0, 20, true);
  }, [controlsOut, focusPos, focus, xray]);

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
      const d = Math.max(c.distance * 0.4, 1.5);
      const dir = new THREE.Vector3().subVectors(camera.position, c.getTarget(new THREE.Vector3())).normalize();
      c.setLookAt(hit.x + dir.x * d, hit.y + dir.y * d, hit.z + dir.z * d, hit.x, hit.y, hit.z, true);
    };
    el.addEventListener("dblclick", onDbl);
    return () => el.removeEventListener("dblclick", onDbl);
  }, [gl, camera, raycaster, pointer]);

  useFrame((_, dt) => {
    const c = controls.current;
    if (!c) return;
    void dt; // no idle auto-orbit (avoids shimmer); the scene moves only when you move it
    Object.assign(exag, overviewExag(c.distance));
  });

  return (
    <>
      <CameraControls
        ref={controls}
        minDistance={0.4}
        maxDistance={340}
        maxPolarAngle={Math.PI * 0.75}
        dollySpeed={0.8}
        onStart={() => {
          idle.current = false;
          window.clearTimeout(timer.current);
          timer.current = window.setTimeout(() => (idle.current = true), 15000);
        }}
      />
      {!tilesReady && (
        <TerrainMesh terrain={terrain} frame={frame} segments={700} opacity={xray ? 0.32 : 1}
          material={{ waterLevel: 0, contour: 1000, fogNear: 200, fogFar: 420, edgeFade: 0.12 }} />
      )}
      <TiledTerrain
        terrain={terrain} sizeX={frame.sizeX} sizeZ={frame.sizeZ} unitM={UNIT_M}
        rootZoom={5} maxZoom={14} exag={exag} opacity={xray ? 0.32 : 1}
        material={{ waterLevel: 0, contour: 1000, fogNear: 200, fogFar: 420, edgeFade: frame.sizeX * 0.1 }}
        contour={(h) => contourFor(h, UNIT_M)}
        imagery /* satellite everywhere */
        onReady={() => setTilesReady(true)}
      />
      {catalog && <Hypocenters catalog={catalog} terrain={terrain} frame={frame} windowDays={windowDays} minMag={minMag} />}
      {faults && showFaults && <Faults faults={faults} terrain={terrain} frame={frame} />}
      {place && (() => {
        const [x, , z] = lonLatToScene(terrain, frame, place.lon, place.lat);
        return (
          <GroundAnchor x={x} z={z} elevM={0} scaleWithDistance={{ ref: 160, min: 0.04, max: 1 }}>
            <Beacon position={[0, 0.05, 0]} color="#3ddc84" height={5} width={0.4} intensity={1} />
          </GroundAnchor>
        );
      })()}
      {live.map((s) => {
        const [x, , z] = lonLatToScene(terrain, frame, s.lon, s.lat);
        return (
          <GroundAnchor key={s.id} x={x} z={z} elevM={0} scaleWithDistance={{ ref: 160, min: 0.04, max: 1 }}>
            <Beacon position={[0, 0.05, 0]} color={EMBER[4]} height={8} width={0.5} intensity={0.9} />
          </GroundAnchor>
        );
      })}
      {focusPos && focus && (
        <ShakingRings x={focusPos[0]} z={focusPos[2]} mag={focus.mag} depth={focus.depth} unitKm={UNIT_M / 1000} />
      )}
      {focusPos && (
        <>
          <mesh position={focusPos} visible={xray}>
            <sphereGeometry args={[0.06 + (focus?.mag ?? 4) * 0.015, 24, 16]} />
            <meshBasicMaterial color={[3, 1.4, 0.5]} toneMapped={false} />
          </mesh>
          <GroundAnchor x={focusPos[0]} z={focusPos[2]} elevM={0} scaleWithDistance={{ ref: 120, min: 0.04, max: 1 }}>
            <Beacon position={[0, 0.02, 0]} color={EMBER[4]} height={2.6} width={0.3} intensity={1} />
          </GroundAnchor>
        </>
      )}
      <DepthAxis frame={frame} visible={xray} />
      <HudProbe terrain={terrain} frame={frame} />
      <DynamicClip />
      <LabelProjector anchors={anchors} refs={refs} />
    </>
  );
}

const DEPTH_TICKS = [0, 100, 200, 300, 400, 500, 600];
const axisPos = (frame: SceneFrame): [number, number] => [frame.sizeX / 2 - 6, frame.sizeZ / 2 - 18];

function DepthAxis({ frame, visible }: { frame: SceneFrame; visible: boolean }) {
  const [x, z] = axisPos(frame);
  const y = (km: number) => (-km * 1000 * DEPTH_EXAG) / UNIT_M;
  if (!visible) return null;
  return (
    <group>
      <Line points={[[x, 0, z], [x, y(600), z]]} color="#9c9c9c" lineWidth={1} transparent opacity={0.5} />
      {DEPTH_TICKS.map((km) => (
        <Line key={km} points={[[x - 0.8, y(km), z], [x + 0.8, y(km), z]]} color="#9c9c9c" lineWidth={1} transparent opacity={0.5} />
      ))}
    </group>
  );
}

export function QuakeScene(props: Props) {
  const [terrain, setTerrain] = useState<Terrain | null>(null);
  const refs = useLabelRefs();
  useEffect(() => {
    loadTerrain("overview").then(setTerrain);
  }, []);
  const exag = useMemo<Exag>(() => ({ land: 14, sea: 3.5, unitM: UNIT_M }), []);
  const controls = useRef<CameraControls | null>(null);
  const anchors = useMemo<LabelAnchor[]>(() => {
    if (!terrain) return [];
    const frame = makeFrame(terrain, UNIT_M, 14, 3);
    const a: LabelAnchor[] = props.live.map((s) => {
      const [x, , z] = lonLatToScene(terrain, frame, s.lon, s.lat);
      return { id: s.id, pos: [x, 0, z], elevM: 0, lift: 8.8, scaleLift: true };
    });
    if (props.place) {
      const [x, , z] = lonLatToScene(terrain, frame, props.place.lon, props.place.lat);
      a.push({ id: "place", pos: [x, 0, z], elevM: 0, lift: 5.6, scaleLift: true });
    }
    const [ax, az] = axisPos(frame);
    for (const km of DEPTH_TICKS) a.push({ id: `d${km}`, pos: [ax + 1.2, (-km * 1000 * DEPTH_EXAG) / UNIT_M, az] });
    if (props.focus) {
      const [x, , z] = lonLatToScene(terrain, frame, props.focus.lon, props.focus.lat);
      for (const L of RING_LEVELS) {
        const r = radiusFor(props.focus.mag, props.focus.depth, L) / 10;
        // labels sit NE of the epicentre so they never collide with the beacon tag above it
        if (r > 0.3) a.push({ id: `ring${L}`, pos: [x + r * 0.574, 0.1, z - r * 0.819] });
      }
    }
    return a;
  }, [terrain, props.live, props.focus, props.place]);

  return (
    <>
      <Canvas dpr={GFX.dpr} camera={{ fov: 36, near: 0.05, far: 3000, position: [120, 70, 170] }} gl={{ antialias: false, powerPreference: "high-performance" }}>
        <color attach="background" args={["#07080a"]} />
        <ExagContext.Provider value={exag}>
          {terrain && <Scene {...props} terrain={terrain} refs={refs} anchors={anchors} exag={exag} controlsOut={controls} />}
        </ExagContext.Provider>
        <EffectComposer multisampling={GFX.msaa} frameBufferType={THREE.UnsignedByteType}>
          <Bloom mipmapBlur intensity={0.8} luminanceThreshold={0.92} luminanceSmoothing={0.05} />
          <Vignette eskil={false} offset={0.2} darkness={0.8} />
          <SMAA />
        </EffectComposer>
      </Canvas>
      {terrain && (
        <div className="labels-layer local">
          {props.place && (
            <div ref={labelRef(refs, "place")} className="label-anchor">
              <div className="map-label place-label" style={{ pointerEvents: "none" }}><span>◎ {props.place.name}</span></div>
            </div>
          )}
          {props.live.map((s) => (
            <div key={s.id} ref={labelRef(refs, s.id)} className="label-anchor">
              <div className="map-label" style={{ pointerEvents: "none" }}><span>M{s.mag.toFixed(1)} sequence</span></div>
            </div>
          ))}
          <button className="btn scene-reset-q" onClick={() => {
            const c = controls.current;
            if (!c) return;
            c.smoothTime = 1.0;
            c.setLookAt(62, 38, 232, 0, -28, -4, true);
          }}>⟲ Reset view</button>
          {props.focus && RING_LEVELS.map((L) => (
            <div key={L} ref={labelRef(refs, `ring${L}`)} className="label-anchor">
              <span className="scene-tag ring-tag mono" style={{ opacity: radiusFor(props.focus!.mag, props.focus!.depth, L) > 3 ? 1 : 0 }}>{ROMAN[L]} · {MMI_LABEL[L]}</span>
            </div>
          ))}
          {DEPTH_TICKS.map((km) => (
            <div key={km} ref={labelRef(refs, `d${km}`)} className="label-anchor">
              <span className="scene-tag right mono depth-tick" style={{ opacity: props.xray ? 0.9 : 0 }}>{km === 0 ? "sea level" : `${km} km deep`}</span>
            </div>
          ))}
        </div>
      )}
    </>
  );
}
