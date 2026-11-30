import { Line } from "@react-three/drei";
import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import type { Line2 } from "three-stdlib";
import { EMBER, NEUTRAL } from "../lib/data";
import type { ActiveStorm, Storm } from "../lib/hazards";
import { stormInfo } from "../lib/hazards";
import { Beacon } from "./Beacon";
import { GroundAnchor } from "./GroundAnchor";
import { useMap } from "./MapStage";

/* All historical tracks as one GPU line set, filtered in the shader; the selected
   storm gets a bright trail and an eye marker that replays its path once.
   Hovering finds the visible track nearest the pointer on screen (mouse: hover
   card + click to replay; touch: tap shows the card). */

export const windColor = (kt: number | null) =>
  kt == null || kt < 34 ? NEUTRAL : kt < 64 ? EMBER[1] : kt < 100 ? EMBER[2] : kt < 130 ? EMBER[3] : EMBER[4];

const vert = /* glsl */ `
  attribute vec3 color;
  attribute float aSeason;
  attribute float aWind;
  attribute float aPeak;
  attribute float aIdx;
  uniform float uS0; uniform float uS1; uniform float uMinWind; uniform float uSel; uniform float uHover; uniform float uOpacity;
  varying vec3 vColor; varying float vA;
  void main() {
    vColor = color;
    // filter whole storms by their peak strength; fade each segment by its own wind
    bool on = aSeason >= uS0 && aSeason <= uS1 && aPeak >= uMinWind;
    float a = on ? uOpacity * (0.35 + 0.65 * smoothstep(30.0, 130.0, aWind)) : 0.0;
    if (uSel >= 0.0 && abs(aIdx - uSel) > 0.5) a *= 0.25;
    if (uHover >= 0.0 && abs(aIdx - uHover) < 0.5) { a = on ? 1.0 : 0.0; vColor = min(vColor * 1.5, vec3(1.0)); }
    vA = a;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;
const frag = /* glsl */ `
  varying vec3 vColor; varying float vA;
  void main() {
    if (vA <= 0.001) discard;
    gl_FragColor = vec4(vColor, vA);
    #include <colorspace_fragment>
  }
`;

export interface ReplayState { name: string; time: string; wind: number | null; progress: number }

export interface TrackHover { storm: Storm; x: number; y: number; touch: boolean }

export function TyphoonTracks({ storms, seasons, minWind = 0, selected, opacity = 0.7, replay, onReplayEnd, onHover, onPick }: {
  storms: Storm[]; seasons: [number, number]; minWind?: number; selected?: Storm | null; opacity?: number;
  replay?: ReplayState; onReplayEnd?: () => void;
  /** pointer over a visible track (x, y in canvas pixels), or null */
  onHover?: (h: TrackHover | null) => void;
  /** mouse click on a track */
  onPick?: (s: Storm) => void;
}) {
  const { project } = useMap();
  const { camera, gl } = useThree();
  const index = useMemo(() => new Map(storms.map((s, i) => [s.id, i])), [storms]);
  const hoverIdx = useRef(-1);

  const geometry = useMemo(() => {
    const pos: number[] = [], col: number[] = [], sea: number[] = [], wind: number[] = [], peak: number[] = [], idx: number[] = [];
    const c = new THREE.Color();
    storms.forEach((s, si) => {
      for (let k = 0; k < s.lat.length - 1; k++) {
        const w = Math.max(s.w[k] ?? 0, s.w[k + 1] ?? 0);
        for (const j of [k, k + 1]) {
          const p = project(s.lon[j], s.lat[j]);
          pos.push(p.x, 0.07, p.z);
          c.set(windColor(s.w[j]));
          col.push(c.r, c.g, c.b);
          sea.push(s.season);
          wind.push(w);
          peak.push(s.maxWind ?? 0);
          idx.push(si);
        }
      }
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
    g.setAttribute("aSeason", new THREE.Float32BufferAttribute(sea, 1));
    g.setAttribute("aWind", new THREE.Float32BufferAttribute(wind, 1));
    g.setAttribute("aPeak", new THREE.Float32BufferAttribute(peak, 1));
    g.setAttribute("aIdx", new THREE.Float32BufferAttribute(idx, 1));
    g.computeBoundingSphere();
    return g;
  }, [storms, project]);
  useEffect(() => () => geometry.dispose(), [geometry]);

  const mat = useMemo(() => new THREE.ShaderMaterial({
    vertexShader: vert, fragmentShader: frag, transparent: true, depthTest: false, depthWrite: false,
    uniforms: { uS0: { value: 0 }, uS1: { value: 9999 }, uMinWind: { value: 0 }, uSel: { value: -1 }, uHover: { value: -1 }, uOpacity: { value: opacity } },
  }), []); // eslint-disable-line react-hooks/exhaustive-deps

  useFrame(() => {
    mat.uniforms.uS0.value = seasons[0];
    mat.uniforms.uS1.value = seasons[1];
    mat.uniforms.uMinWind.value = minWind;
    mat.uniforms.uSel.value = selected ? index.get(selected.id) ?? -1 : -1;
    mat.uniforms.uOpacity.value += (opacity - mat.uniforms.uOpacity.value) * 0.1;
    mat.uniforms.uHover.value = hoverIdx.current;
  });

  // scene positions per storm, for picking
  const scenePts = useMemo(() => storms.map((s) => s.lat.map((la, j) => { const p = project(s.lon[j], la); return new THREE.Vector3(p.x, 0.07, p.z); })), [storms, project]);
  const filt = useRef({ seasons, minWind });
  filt.current = { seasons, minWind };
  const cb = useRef({ onHover, onPick });
  cb.current = { onHover, onPick };
  useEffect(() => {
    if (!onHover && !onPick) return;
    const el = gl.domElement;
    const v = new THREE.Vector3();
    let raf = 0, down: { x: number; y: number } | null = null;
    const nearest = (px: number, py: number) => {
      const { seasons: [s0, s1], minWind: mw } = filt.current;
      const W = el.clientWidth, H = el.clientHeight;
      let best = -1, bd = 10; // px
      storms.forEach((s, si) => {
        if (s.season < s0 || s.season > s1 || (s.maxWind ?? 0) < mw) return;
        let ax = 0, ay = 0, aok = false;
        for (const p of scenePts[si]) {
          v.copy(p).project(camera);
          const ok = v.z < 1;
          const bx = (v.x * 0.5 + 0.5) * W, by = (-v.y * 0.5 + 0.5) * H;
          if (ok && aok) {
            const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
            const t = L ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / L)) : 0;
            const d = Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
            if (d < bd) { bd = d; best = si; }
          }
          ax = bx; ay = by; aok = ok;
        }
      });
      return best;
    };
    const report = (e: PointerEvent, touch: boolean) => {
      const r = el.getBoundingClientRect();
      const x = e.clientX - r.left, y = e.clientY - r.top;
      const i = nearest(x, y);
      hoverIdx.current = i;
      el.style.cursor = i >= 0 && !touch ? "pointer" : "";
      cb.current.onHover?.(i >= 0 ? { storm: storms[i], x, y, touch } : null);
      return i;
    };
    const onMove = (e: PointerEvent) => {
      if (e.pointerType === "touch" || e.buttons) return; // no hover while dragging the map
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => report(e, false));
    };
    const onDown = (e: PointerEvent) => { down = { x: e.clientX, y: e.clientY }; };
    const onUp = (e: PointerEvent) => {
      if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) { // a drag, not a tap
        down = null;
        if (e.pointerType === "touch") cb.current.onHover?.(null); // the map moved: a tapped card no longer lines up
        return;
      }
      down = null;
      const touch = e.pointerType === "touch";
      const i = report(e, touch);
      if (i >= 0 && !touch) cb.current.onPick?.(storms[i]);
    };
    // Touch pointers "leave" as the finger lifts, right after the tap that opened a card; ignoring
    // that keeps the card up until the next tap or drag, so its Replay button can be reached.
    const onLeave = (e: PointerEvent) => {
      if (e.pointerType === "touch") return;
      hoverIdx.current = -1; el.style.cursor = ""; cb.current.onHover?.(null);
    };
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerdown", onDown);
    el.addEventListener("pointerup", onUp);
    el.addEventListener("pointerleave", onLeave);
    return () => {
      cancelAnimationFrame(raf);
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerdown", onDown);
      el.removeEventListener("pointerup", onUp);
      el.removeEventListener("pointerleave", onLeave);
      el.style.cursor = "";
    };
  }, [gl, camera, storms, scenePts, !!onHover, !!onPick]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <group>
      <lineSegments geometry={geometry} material={mat} renderOrder={6} frustumCulled={false} />
      {selected && <StormReplay key={selected.id} storm={selected} replay={replay} onEnd={onReplayEnd} />}
    </group>
  );
}

function StormReplay({ storm, replay, onEnd }: { storm: Storm; replay?: ReplayState; onEnd?: () => void }) {
  const { project } = useMap();
  const pts = useMemo(() => storm.lat.map((la, i) => {
    const p = project(storm.lon[i], la);
    return new THREE.Vector3(p.x, 0.09, p.z);
  }), [storm, project]);
  const colors = useMemo(() => storm.w.map((w) => new THREE.Color(windColor(w)).multiplyScalar(1.6)), [storm]);
  const line = useRef<Line2>(null);
  const eye = useRef<THREE.Group>(null);
  const spin = useRef<THREE.Mesh>(null);
  const t0 = useRef<number | null>(null);
  const done = useRef(false);
  const DURATION = Math.min(14, Math.max(6, storm.lat.length * 0.12));

  useFrame((s, dt) => {
    if (t0.current == null) t0.current = s.clock.elapsedTime;
    const prog = Math.min(1, (s.clock.elapsedTime - t0.current) / DURATION);
    const f = prog * (pts.length - 1);
    const i = Math.floor(f), k = f - i;
    const a = pts[i], b = pts[Math.min(i + 1, pts.length - 1)];
    if (eye.current) eye.current.position.set(a.x + (b.x - a.x) * k, 0.1, a.z + (b.z - a.z) * k);
    if (spin.current) spin.current.rotation.z -= dt * 2.2;
    const g = line.current?.geometry as unknown as { instanceCount: number } | undefined;
    if (g) g.instanceCount = Math.max(1, Math.ceil(f));
    if (replay) {
      const wi = storm.w[i] ?? storm.w[Math.min(i + 1, storm.w.length - 1)];
      const hrs = storm.t[i] + (storm.t[Math.min(i + 1, storm.t.length - 1)] - storm.t[i]) * k;
      replay.name = storm.local ? `${storm.name} (${storm.local})` : storm.name;
      replay.time = new Date(Date.UTC(1980, 0, 1) + hrs * 3600e3).toISOString();
      replay.wind = wi;
      replay.progress = prog;
    }
    if (prog >= 1 && !done.current) {
      done.current = true;
      onEnd?.();
    }
  });

  return (
    <group renderOrder={8}>
      <Line ref={line} points={pts} vertexColors={colors} lineWidth={3} transparent opacity={0.95} depthTest={false} renderOrder={8} />
      <group ref={eye}>
        <mesh rotation-x={-Math.PI / 2} renderOrder={9}>
          <circleGeometry args={[0.18, 32]} />
          <meshBasicMaterial color={[2.4, 2.2, 2]} toneMapped={false} depthTest={false} transparent />
        </mesh>
        <mesh ref={spin} rotation-x={-Math.PI / 2} renderOrder={9}>
          <ringGeometry args={[0.45, 0.9, 48, 1, 0, Math.PI * 1.4]} />
          <meshBasicMaterial color={EMBER[4]} transparent opacity={0.55} depthTest={false} side={THREE.DoubleSide} />
        </mesh>
      </group>
    </group>
  );
}

export function ActiveStorms({ storms, hovered, focused, onHover, onSelect }: {
  storms: ActiveStorm[];
  /** interaction keys are `t:<id>`, shared with the home panel rows */
  hovered?: string | null; focused?: string | null;
  onHover?: (key: string | null) => void; onSelect?: (key: string) => void;
}) {
  const { project } = useMap();
  return (
    <group>
      {storms.map((s) => {
        const key = `t:${s.id}`;
        const p = project(s.lon, s.lat);
        const info = stormInfo(s);
        const color = windColor(info.windKt);
        const at = (t: { lon: number; lat: number }) => { const q = project(t.lon, t.lat); return new THREE.Vector3(q.x, 0.1, q.z); };
        const obs = s.track.filter((t) => !t.forecast);
        const fc = s.track.filter((t) => t.forecast).map(at);
        const obsPts = obs.map(at);
        const obsColors = obs.map((t) => new THREE.Color(windColor(t.wind_kmh != null ? t.wind_kmh / 1.852 : info.windKt)));
        const dim = !!focused && focused !== key;
        return (
          <group key={s.id}>
            <GroundAnchor x={p.x} z={p.z} elevM={0} scaleWithDistance={{ ref: 120, min: 0.05, max: 1 }}>
              <Beacon position={[0, 0, 0]} color={color} height={6} width={0.55} intensity={1}
                highlighted={hovered === key || focused === key} dimmed={dim}
                onPointerOver={onHover ? () => onHover(key) : undefined} onPointerOut={onHover ? () => onHover(null) : undefined}
                onClick={onSelect ? () => onSelect(key) : undefined} />
            </GroundAnchor>
            {obsPts.length > 1 && <Line points={obsPts} vertexColors={obsColors} lineWidth={2.4} depthTest={false} transparent opacity={dim ? 0.3 : 0.95} />}
            {fc.length > 0 && <Line points={[new THREE.Vector3(p.x, 0.1, p.z), ...fc]} color={color} lineWidth={2} dashed dashSize={0.6} gapSize={0.4} depthTest={false} transparent opacity={dim ? 0.25 : 0.85} />}
          </group>
        );
      })}
    </group>
  );
}
