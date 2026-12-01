import { useThree } from "@react-three/fiber";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigationType, useSearchParams } from "react-router-dom";
import * as THREE from "three";
import { Hud } from "../components/Hud";
import { SheetHandle, useSheet } from "../components/Sheet";
import { IS_PHONE, safeTop } from "../lib/device";
import { hasNavigated } from "../lib/navMemory";
import { EMBER, NEUTRAL } from "../lib/data";
import { fmtPct } from "../lib/format";
import type { Muni, Place, PlaceReport, Shares } from "../lib/hazards";
import { LEVELS, analyze, ktToKmh, loadMunis, loadMuniShape, loadPlaces, searchPlaces, stormLabel } from "../lib/hazards";
import { MMI_LABEL, roman } from "../lib/shaking";
import { Line } from "@react-three/drei";
import { useFrame } from "@react-three/fiber";
import { GroundAnchor } from "../three/GroundAnchor";
import { useExag } from "../three/exag";
import { MapStage, useMap, type MapApi } from "../three/MapStage";
import { TargetMarker } from "../three/TargetMarker";
import PAGES from "../lib/pages.json";

type Phase = "idle" | "acquiring" | "descending" | "locked";
interface Target {
  name: string; sub: string; lat: number; lon: number; province?: string;
  /** City/municipality; with scope "muni" the whole municipality is assessed. */
  muni?: number; scope?: "muni" | "local"; areaKm2?: number;
}

const R = 6378137;
const pct = (x: number) => `${Math.round(x * 100)}%`;
const fmtCount = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n));
const levelColor = (l: number) => (l <= 0 ? NEUTRAL : EMBER[Math.min(4, l)]);
const MONTHS_LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/* Double-click anywhere on the map to analyse that point. */
function PickSurface({ onPick }: { onPick: (lat: number, lon: number) => void }) {
  const { terrain, frame } = useMap();
  const { gl, camera, raycaster, pointer } = useThree();
  useEffect(() => {
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    const hit = new THREE.Vector3();
    const h = () => {
      raycaster.setFromCamera(pointer, camera);
      if (!raycaster.ray.intersectPlane(plane, hit)) return;
      const u = hit.x / frame.sizeX + 0.5, v = hit.z / frame.sizeZ + 0.5;
      if (u < 0 || u > 1 || v < 0 || v > 1) return;
      const mx = terrain.merc.x0 + u * (terrain.merc.x1 - terrain.merc.x0);
      const my = terrain.merc.y1 - v * (terrain.merc.y1 - terrain.merc.y0);
      onPick((Math.atan(Math.sinh(my / R)) * 180) / Math.PI, (mx / R) * (180 / Math.PI));
    };
    gl.domElement.addEventListener("dblclick", h);
    return () => gl.domElement.removeEventListener("dblclick", h);
  }, [gl, camera, raycaster, pointer, terrain, frame, onPick]);
  return null;
}

function Marker({ t, locked }: { t: Target; locked: boolean }) {
  const { project } = useMap();
  const p = project(t.lon, t.lat);
  return (
    <GroundAnchor x={p.x} z={p.z} elevM={p.elev}>
      <TargetMarker x={0} z={0} y={0.02} locked={locked} />
    </GroundAnchor>
  );
}

/* The assessed city/municipality, outlined on the ground. */
function MuniOutline({ id }: { id: number }) {
  const { project } = useMap();
  const exag = useExag();
  const g = useRef<THREE.Group>(null);
  const [rings, setRings] = useState<[number, number][][] | null>(null);
  useEffect(() => {
    let live = true;
    loadMuniShape(id).then((r) => live && setRings(r)).catch(() => null);
    return () => { live = false; };
  }, [id]);
  // heights in metres / unit; the group's y-scale applies the live exaggeration
  const lines = useMemo(() => (rings ?? []).map((ring) => ring.map(([lon, lat]) => {
    const p = project(lon, lat);
    return new THREE.Vector3(p.x, (Math.max(p.elev, 0) + 40) / exag.unitM, p.z);
  })), [rings, project, exag.unitM]);
  useFrame(() => { if (g.current) g.current.scale.y = exag.land; });
  if (!lines.length) return null;
  return (
    <group ref={g}>
      {lines.map((pts, i) => (
        <group key={i}>
          <Line points={pts} color="#3ddc84" lineWidth={5} transparent opacity={0.16} depthTest={false} renderOrder={8} />
          <Line points={pts} color="#3ddc84" lineWidth={1.6} transparent opacity={0.95} dashed dashSize={0.18} gapSize={0.1} depthTest={false} renderOrder={9} />
        </group>
      ))}
    </group>
  );
}

/* Coordinates that resolve digit-by-digit while the camera descends. */
function Scramble({ target, resolve }: { target: Target; resolve: number }) {
  const el = useRef<HTMLSpanElement>(null);
  const prog = useRef(resolve);
  prog.current = resolve;
  useEffect(() => {
    const final = `${Math.abs(target.lat).toFixed(4)}°${target.lat >= 0 ? "N" : "S"}  ${Math.abs(target.lon).toFixed(4)}°${target.lon >= 0 ? "E" : "W"}`;
    let raf = 0, last = 0, shown = 0;
    const tick = (now: number) => {
      if (now - last > 55) {
        last = now;
        shown += (prog.current - shown) * 0.25;
        const k = Math.floor(shown * final.length);
        let s = "";
        for (let i = 0; i < final.length; i++) {
          const ch = final[i];
          s += i < k || !/[0-9]/.test(ch) ? ch : String(Math.floor(Math.random() * 10));
        }
        if (el.current) el.current.textContent = s;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target]);
  return <span ref={el} className="mono" />;
}

export function PlacePage() {
  const [params, setParams] = useSearchParams();
  const [places, setPlaces] = useState<Place[]>([]);
  const [munis, setMunis] = useState<Map<number, Muni> | null>(null); // null until loaded (empty if unavailable)
  const [q, setQ] = useState("");
  const [focusSug, setFocusSug] = useState(false);
  const [target, setTarget] = useState<Target | null>(null);
  const [phase, setPhase] = useState<Phase>("idle");
  const [resolve, setResolve] = useState(0);
  const [report, setReport] = useState<PlaceReport | null>(null);
  const [ready, setReady] = useState(false);
  const map = useRef<MapApi>(null);
  const run = useRef(0);
  const sheet = useSheet("peek");

  useEffect(() => {
    document.title = PAGES.place.title;
    loadPlaces().then(setPlaces);
    loadMunis().then(setMunis);
  }, []);

  const sugg = useMemo(() => searchPlaces(places, q), [places, q]);

  // quick: coming back from a page this dossier linked to; skip the descent from orbit
  const acquire = useCallback(async (t: Target, quick = false) => {
    const id = ++run.current;
    setTarget(t);
    setReport(null);
    setPhase("acquiring");
    setResolve(0);
    setQ("");
    setFocusSug(false);
    const analysis = analyze(t.lat, t.lon, t.name, t.province, { muniId: t.muni, scope: t.scope });
    // frame a whole municipality; a single point gets the close-in view
    const finalKm = t.scope === "muni" && t.areaKm2 ? Math.min(110, Math.max(14, Math.sqrt(t.areaKm2) * 2.9)) : 38;
    const m = map.current;
    if (!m) return;
    const alive = () => run.current === id;
    // On a phone the place is framed in the strip between the search box and the dossier sheet.
    // Every step of the descent aims at the middle of that strip, where the reticle is drawn
    // (mobile.css), so the place holds still on screen instead of sliding over at the end.
    const pad = IS_PHONE
      ? { top: 140 + safeTop(), bottom: Math.round(window.innerHeight * 0.46) + 20, left: 24, right: 24 }
      : undefined;
    if (!quick) {
      await m.flyTo(t.lon, t.lat, 1800, { tiltDeg: 4, azimuthDeg: 0, seconds: 1.6, padding: pad });
      if (!alive()) return;
      setPhase("descending");
      setResolve(0.35);
      await m.flyTo(t.lon, t.lat, 320, { tiltDeg: 12, azimuthDeg: 8, seconds: 1.4, padding: pad });
      if (!alive()) return;
    }
    setResolve(0.75);
    if (pad) {
      const half = t.scope === "muni" && t.areaKm2 ? Math.sqrt(t.areaKm2) / 2 : 2.5;
      const dLat = half / 110.6, dLon = half / (111.3 * Math.cos((t.lat * Math.PI) / 180));
      const box = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => ({ lat: t.lat + a * dLat, lon: t.lon + b * dLon }));
      await m.fitPoints(box, { tiltDeg: 45, azimuthDeg: 28, seconds: quick ? 1.2 : 1.7, padding: pad });
    } else {
      await m.flyTo(t.lon, t.lat, finalKm, { tiltDeg: 48, azimuthDeg: 28, seconds: quick ? 1.2 : 1.7 });
    }
    if (!alive()) return;
    setResolve(1);
    setPhase("locked");
    const r = await analysis;
    if (alive()) setReport(r);
  }, []);

  // A place that IS a city/municipality is assessed city-wide, centred on the
  // municipality (GeoNames points can sit at a city's edge: Antipolo's is in
  // the lowlands beside Marikina). Anything else is assessed locally.
  const placeTarget = useCallback((p: Place): Target => {
    const sub = [p.province, p.region].filter(Boolean).join(" · ");
    const m = p.muni ? munis?.get(p.muni) : undefined;
    if (p.isMuni && m && m.lat != null) {
      return { name: p.name, sub, lat: m.lat, lon: m.lon, province: p.province, muni: m.id, scope: "muni", areaKm2: m.areaKm2 };
    }
    return { name: p.name, sub: m ? `${m.name} · ${sub}` : sub, lat: p.lat, lon: p.lon, province: p.province, muni: m?.id, scope: "local" };
  }, [munis]);

  // Returning (browser Back, or a "Back to …" link from a page this dossier opened) skips the long acquisition.
  const loc = useLocation();
  const navType = useNavigationType();
  const quickReturn = (navType === "POP" && hasNavigated()) || !!(loc.state as { returning?: boolean } | null)?.returning;

  // deep links: /place?q=Name, /place?muni=<id> (exact city or municipality) or /place?lat=..&lon=..
  useEffect(() => {
    if (!ready || !places.length || !munis) return;
    const lat = Number(params.get("lat")), lon = Number(params.get("lon")), name = params.get("q");
    const m = munis.get(Number(params.get("muni")));
    if (m && m.lat != null) {
      const p = places.find((x) => x.isMuni && x.muni === m.id);
      acquire(p ? placeTarget(p) : { name: m.name, sub: m.province ?? "", lat: m.lat, lon: m.lon, province: m.province ?? undefined, muni: m.id, scope: "muni", areaKm2: m.areaKm2 }, quickReturn);
    } else if (params.has("lat") && Number.isFinite(lat) && Number.isFinite(lon)) {
      acquire({ name: params.get("name") || "Selected point", sub: "", lat, lon, scope: "local" }, quickReturn);
    } else if (name) {
      const p = searchPlaces(places, name, 1)[0];
      if (p) acquire(placeTarget(p), quickReturn);
    }
  }, [ready, places, munis]); // eslint-disable-line react-hooks/exhaustive-deps

  const choose = (p: Place) => {
    setParams({ q: p.name }, { replace: true });
    acquire(placeTarget(p));
  };
  const pickPoint = useCallback((lat: number, lon: number) => {
    // name it after the nearest known place
    let best: Place | null = null, bd = Infinity;
    for (const p of places) {
      const d = (p.lat - lat) ** 2 + ((p.lon - lon) * Math.cos((lat * Math.PI) / 180)) ** 2;
      if (d < bd) { bd = d; best = p; }
    }
    const km = Math.sqrt(bd) * 111;
    const name = best && km < 3 ? best.name : best ? `${km.toFixed(0)} km from ${best.name}` : "Selected point";
    setParams({ lat: lat.toFixed(4), lon: lon.toFixed(4), name }, { replace: true });
    acquire({ name, sub: best ? [best.province, best.region].filter(Boolean).join(" · ") : "", lat, lon, province: best?.province, scope: "local" });
  }, [places, acquire, setParams]);

  const reset = () => { run.current++; setTarget(null); setReport(null); setPhase("idle"); map.current?.home(1.4); setParams({}, { replace: true }); };

  return (
    <div className="place">
      <MapStage ref={map} onReady={() => setReady(true)}>
        <PickSurface onPick={pickPoint} />
        {target && <Marker t={target} locked={phase === "locked"} />}
        {target && phase === "locked" && (report?.muni?.id ?? target.muni) ? <MuniOutline id={(report?.muni?.id ?? target.muni)!} /> : null}
      </MapStage>
      <Hud fixed label={target ? `TARGET · ${target.name.toUpperCase()}${target.scope === "muni" && target.areaKm2 ? ` · AREA ${Math.round(target.areaKm2)} KM²` : ""}` : "AREA LOOKUP · SELECT A TARGET"} />

      <div className={`place-search glass ${target ? "compact" : ""}`}>
        {!target && (
          <>
            <div className="eyebrow">Area lookup</div>
            <h1 className="place-title">Any place, every hazard.</h1>
            <p className="lede">Search any city or town, or double-click the map, for its record of volcanic, earthquake, typhoon, flood and landslide hazards.</p>
          </>
        )}
        <div className="search-wrap">
          <input className="search" value={q} placeholder="Search a city, town or municipality…" autoFocus
            onChange={(e) => setQ(e.target.value)} onFocus={() => setFocusSug(true)} onBlur={() => setTimeout(() => setFocusSug(false), 150)}
            onKeyDown={(e) => { if (e.key === "Enter" && sugg[0]) choose(sugg[0]); }} />
          {focusSug && sugg.length > 0 && (
            <ul className="sugg">
              {sugg.map((p) => (
                <li key={`${p.name}-${p.lat}`}><button onMouseDown={() => choose(p)}><b>{p.name}</b><span>{[p.province, p.region].filter(Boolean).join(" · ")}</span></button></li>
              ))}
            </ul>
          )}
        </div>
        {!target && (
          <div className="place-try">
            {["Marikina", "Tacloban City", "Legazpi", "Baguio", "Cagayan de Oro", "Tagaytay"].map((n) => (
              <button key={n} className="btn" onClick={() => { const p = searchPlaces(places, n, 1)[0]; if (p) choose(p); }}>{n}</button>
            ))}
          </div>
        )}
      </div>

      {target && phase !== "idle" && (
        <div className={`acq ${phase}`}>
          <svg className="acq-reticle" viewBox="0 0 200 200" aria-hidden>
            <circle cx="100" cy="100" r="86" className="r1" />
            <circle cx="100" cy="100" r="60" className="r2" />
            <path d="M100 4v26M100 170v26M4 100h26M170 100h26" />
            <path d="M58 58l10 10M142 58l-10 10M58 142l10-10M142 142l-10-10" className="diag" />
          </svg>
          <div className="acq-text mono">
            <div className="acq-status">{phase === "locked" ? "TARGET LOCKED" : phase === "descending" ? "DESCENDING · RESOLVING" : "ACQUIRING TARGET"}</div>
            <Scramble target={target} resolve={resolve} />
          </div>
        </div>
      )}

      {target && phase === "locked" && (
        <aside className={`dossier glass sheet ${sheet.state}`}>
          <SheetHandle sheet={sheet} label="hazard dossier" />
          <div className="dz-head">
            <div>
              <div className="eyebrow">Hazard dossier</div>
              <h2>{target.name}</h2>
              <div className="faint" style={{ fontSize: 12 }}>{target.sub}</div>
            </div>
            <button className="btn" onClick={reset} aria-label="Close">×</button>
          </div>
          {!report ? (
            <div className="dz-loading mono"><span>ANALYZING HAZARD RECORDS…</span><i /></div>
          ) : (
            <Dossier r={report} name={target.name} />
          )}
        </aside>
      )}
    </div>
  );
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function Level({ label, level, why }: { label: string; level: number; why: string }) {
  return (
    <div className="lvl">
      <div className="lvl-top"><span>{label}</span><b style={{ color: level >= 3 ? "var(--ember-5)" : "var(--ink-1)" }}>{LEVELS[level]}</b></div>
      <div className="lvl-bar">{[0, 1, 2, 3, 4].map((i) => <i key={i} style={{ background: i <= level ? levelColor(level) : "rgba(255,255,255,0.07)" }} />)}</div>
      <div className="lvl-why">{why}</div>
    </div>
  );
}

function Dossier({ r, name }: { r: PlaceReport; name: string }) {
  // links keep the place in view on the next page instead of resetting to the whole country,
  // and carry this lookup's address so that page can link straight back to it
  const loc = useLocation();
  const near = `near=${r.lat.toFixed(4)},${r.lon.toFixed(4)}&name=${encodeURIComponent(name)}&from=${encodeURIComponent(loc.pathname + loc.search)}`;
  const v0 = r.volcano.nearest[0];
  const t = r.typhoon, q = r.quake, f = r.flood, l = r.landslide;
  const cityWide = r.scope === "muni" && !!r.muni;
  const where = cityWide ? `across ${r.muni!.name}` : "within 1 km";
  const fz = cityWide && f.city?.f100 ? f.city : { f100: f.noah100, f5: f.noah5, surge: f.surge };
  const lz: Shares | null = cityWide && l.city ? l.city : l.noah;
  const floodWhy = fz.f100
    ? `${cap(where)}: ${pct(fz.f100.med)} of land floods 0.5 m+ in a 100-year rain${fz.f5 ? `, ${pct(fz.f5.med)} in a 5-year rain` : ""}${fz.surge && fz.surge.low > 0.02 ? ` · ${pct(fz.surge.low)} in the storm-surge zone` : ""}`
    : f.share100 > 0.005 ? `${pct(f.share100)} of nearby land floods in a 100-year river flood` : f.coastal && f.lowShare > 0.3 ? "Low-lying coastal land, exposed to storm surge" : "Little mapped flood area nearby";
  const slideWhy = lz && (lz.low > 0.01 || cityWide)
    ? `${cap(where)}: ${pct(lz.low)} of land is mapped landslide-prone (${pct(lz.high)} high)${l.events.length ? ` · ${l.events.length} recorded slides within 25 km` : ""}`
    : `${pct(l.steepShare)} of land within 2 km steeper than 30°${l.events.length ? ` · ${l.events.length} recorded slides within 25 km` : ""}`;
  return (
    <div className="dz-body">
      <div className="dz-coords mono">
        {r.lat.toFixed(4)}°N {r.lon.toFixed(4)}°E{r.terrain ? ` · ELEV ${Math.round(r.terrain.elevation)} M` : ""}
      </div>
      {r.muni && (
        <div className="dz-scope">
          {cityWide
            ? <>Flood and landslide ratings cover all of <b>{r.muni.name}</b> ({Math.round(r.muni.areaKm2)} km², outlined on the map).</>
            : <>Ratings are for this spot (within 1 km). Part of <b>{r.muni.name}</b>.</>}
        </div>
      )}
      <section className="dz-sec stagger" style={{ ["--i" as string]: 0 }}>
        <div className="eyebrow">Hazard profile</div>
        <Level label="Typhoon" level={t.level} why={`${t.tyCount} typhoons passed within 100 km since ${t.years.slice(0, 4)} · ${fmtPct(t.pYear)} chance in any year`} />
        <Level label="Flooding" level={f.level} why={floodWhy} />
        <Level label="Landslide" level={l.level} why={slideWhy} />
        <Level label="Earthquake" level={q.level} why={`${q.strongCount} strong-shaking events (est. intensity VI+) since 1901${q.fault ? ` · ${q.fault.name} ${q.fault.km.toFixed(0)} km away` : ""}`} />
        <Level label="Volcanic" level={r.volcano.level} why={v0 ? `${v0.v.name} ${v0.km.toFixed(0)} km away${v0.inPdz ? ", inside its Permanent Danger Zone" : ""}` : "No active volcano nearby"} />
      </section>

      <section className="dz-sec stagger" style={{ ["--i" as string]: 1 }}>
        <div className="eyebrow">Typhoons · {t.years}</div>
        <div className="dz-stats">
          <div><b>{t.tyCount}</b><span>typhoons within 100 km</span></div>
          <div><b>{t.perDecade.toFixed(1)}</b><span>per decade</span></div>
          <div><b>{fmtPct(t.pYear)}</b><span>chance in any year</span></div>
        </div>
        {t.strongest && <p>Strongest: <b>{stormLabel(t.strongest.storm)}</b>, {t.strongest.storm.season}, about {ktToKmh(t.strongest.wind)} km/h, {t.strongest.km.toFixed(0)} km away.</p>}
        {t.months.some((m) => m > 0) && <MonthStrip months={t.months} />}
        {t.recent.length > 0 && <p className="faint">Most recent: {t.recent.map((p) => `${stormLabel(p.storm)} ${p.storm.season}`).join(" · ")}</p>}
        <Link to={`/typhoons?${near}`} className="dz-link">Typhoon tracks near {name} →</Link>
      </section>

      <section className="dz-sec stagger" style={{ ["--i" as string]: 2 }}>
        <div className="eyebrow">Flooding · {cityWide ? `all of ${r.muni!.name}` : "land within 1 km"}</div>
        {fz.f100 ? (
          <div className="dz-stats">
            <div><b>{fz.f5 ? pct(fz.f5.med) : "n/a"}</b><span>floods 0.5 m+ in a 5-year rain (frequent)</span></div>
            <div><b>{pct(fz.f100.med)}</b><span>in a 100-year rain · {pct(fz.f100.high)} deeper than 1.5 m</span></div>
            <div><b>{fz.surge ? pct(fz.surge.low) : "n/a"}</b><span>in the worst-case storm-surge zone (&gt; 4 m)</span></div>
          </div>
        ) : (
          <div className="dz-stats">
            <div><b>{pct(f.share10)}</b><span>floods in a 10-year river flood</span></div>
            <div><b>{pct(f.share100)}</b><span>in a 100-year flood{f.depth100 ? ` · up to ${f.depth100.toFixed(1)} m` : ""}</span></div>
            <div><b>{r.terrain ? pct(f.lowShare) : "n/a"}</b><span>below 5 m elevation</span></div>
          </div>
        )}
        {!cityWide && r.muni && f.city?.f100 && (
          <p>Across {r.muni.name} as a whole, {pct(f.city.f100.med)} of land floods 0.5 m+ in a 100-year rain.</p>
        )}
        <p className="faint" style={{ fontSize: 11 }}>{f.source === "NOAH" ? "UP NOAH flood & storm-surge hazard maps (LiDAR/IfSAR, ODbL)." : "Copernicus/JRC global river-flood maps (NOAH data not available here)."}</p>
        {f.coastal && <p>{f.lowShare > 0.3 ? "Coastal and low-lying: exposed to storm surge in strong typhoons (Tacloban, 2013)." : "Coastal location; most nearby land sits above typical surge levels."}</p>}
        {f.rain && (
          <p>Heaviest rain on record here: <b>{Math.round(f.rain.maxDay.mm)} mm</b> in a day ({f.rain.maxDay.date}). About {f.rain.heavyDaysPerYear.toFixed(1)} days a year bring 100 mm or more; {Math.round(f.rain.annualMm).toLocaleString()} mm falls in a typical year.</p>
        )}
        {f.events.length > 0 && (
          <>
            <p><b>{f.events.length}</b> large regional floods recorded over this area{f.eventYears ? ` (${f.eventYears})` : ""}
              {(() => { const d = f.events.reduce((s, e) => s + (e.dead ?? 0), 0); return d ? `, ${d.toLocaleString()} deaths across those events` : ""; })()}:</p>
            <ul className="dz-events">
              {f.events.slice(0, 5).map((e) => (
                <li key={e.id}>
                  <span className="mono">{e.began.slice(0, 7)}</span>
                  <span>{e.cause ?? "Flood"}</span>
                  <span className="faint">{[e.dead ? `${e.dead.toLocaleString()} dead` : null, e.displaced ? `${fmtCount(e.displaced)} displaced` : null].filter(Boolean).join(" · ")}</span>
                </li>
              ))}
            </ul>
            <p className="faint" style={{ fontSize: 11 }}>Dartmouth Flood Observatory archive. Outlines show the wider region affected, not street-level inundation.</p>
          </>
        )}
        <Link to={r.muni ? `/floods?town=${r.muni.id}` : "/floods"} className="dz-link">{r.muni ? `${r.muni.name} on the flood map` : "Flood maps"} and rain watch →</Link>
      </section>

      <section className="dz-sec stagger" style={{ ["--i" as string]: 3 }}>
        <div className="eyebrow">Landslides & mudslides</div>
        <div className="dz-stats">
          <div><b>{lz ? pct(lz.low) : `${Math.round(l.steepShare * 100)}%`}</b><span>{lz ? `mapped landslide-prone ${cityWide ? `across ${r.muni!.name}` : "within 1 km"} · ${pct(lz.high)} high` : "steeper than 30° (within 2 km)"}</span></div>
          <div><b>{Math.round(l.maxSlope)}°</b><span>steepest slope · {pct(l.steepShare)} over 30°</span></div>
          <div><b>{l.events.length}</b><span>recorded slides within 25 km{l.deaths ? ` · ${l.deaths} deaths` : ""}</span></div>
        </div>
        {((cityWide ? l.cityDebris : l.debris) ?? 0) > 0.01 && <p>Part of this area sits on a mapped <b>debris-flow or alluvial-fan</b> zone, where mudflows can run out from the mountains.</p>}
        {l.events.slice(0, 3).map((e, i) => (
          <p key={i} className="faint">{e.date} · {e.title}{e.fatalities ? ` · ${e.fatalities} deaths` : ""}{e.trigger ? ` · ${e.trigger.replace(/_/g, " ")}` : ""}</p>
        ))}
      </section>

      <section className="dz-sec stagger" style={{ ["--i" as string]: 4 }}>
        <div className="eyebrow">Earthquakes</div>
        <div className="dz-stats">
          <div><b>{q.strongCount}</b><span>strong shaking (VI+) since 1901</span></div>
          <div><b>{q.recentM4}</b><span>M4+ within 50 km since 2018</span></div>
          <div><b>{q.fault ? `${q.fault.km.toFixed(0)} km` : "n/a"}</b><span>{q.fault ? `to ${q.fault.name} (~M${q.fault.mmax})` : "no mapped fault"}</span></div>
        </div>
        {q.strong.slice(0, 3).map((e, i) => (
          <p key={i} className="faint">{e.time.slice(0, 4)} · M{e.mag.toFixed(1)} {e.place.replace(/, Philippines$/, "")} · est. intensity {roman(e.mmi)} ({MMI_LABEL[Math.round(e.mmi)]})</p>
        ))}
        <Link to={`/earthquakes?${near}`} className="dz-link">Earthquakes near {name} →</Link>
      </section>

      <section className="dz-sec stagger" style={{ ["--i" as string]: 5 }}>
        <div className="eyebrow">Volcanoes</div>
        {r.volcano.nearest.map((n) => (
          <p key={n.v.slug}><Link to={`/volcano/${n.v.slug}`} className="dz-link inline">{n.v.name}</Link> · {n.km.toFixed(0)} km
            {n.v.monitored ? ` · risk index ${Math.round(n.v.risk.score)} (${n.v.risk.band})` : ""}{n.inPdz ? " · inside the danger zone" : ""}</p>
        ))}
      </section>

      {r.news.length > 0 && (
        <section className="dz-sec stagger" style={{ ["--i" as string]: 6 }}>
          <div className="eyebrow">In the news · GMA News Online</div>
          {r.news.map((n) => <p key={n.link}><a href={n.link} target="_blank" rel="noreferrer" className="dz-link inline">{n.title} ↗</a></p>)}
          <p className="faint" style={{ fontSize: 11 }}>Headlines © GMA Network, linked to the original.</p>
        </section>
      )}

      <p className="dz-note">
        Indicators from public data. Flood, storm-surge and landslide hazard: UP NOAH / DOST (ODbL), with Copernicus/JRC as fallback. Typhoons: IBTrACS.
        Rainfall: Open-Meteo / ERA5. Landslides: NASA Global Landslide Catalog. Earthquakes: USGS, PHIVOLCS, GEM. Terrain: AWS.
        For official assessments use PHIVOLCS HazardHunterPH, MGB geohazard maps and PAGASA.
      </p>
    </div>
  );
}

function MonthStrip({ months }: { months: number[] }) {
  const max = Math.max(...months, 1);
  return (
    <div className="mstrip" role="img" aria-label="Typhoons by month">
      {months.map((m, i) => (
        <div key={i} data-tip-head={MONTHS_LONG[i]} data-tip={`${m} typhoon${m === 1 ? "" : "s"} within 100 km since 1980`}>
          <i style={{ height: `${(m / max) * 100}%`, background: m ? EMBER[3] : "transparent" }} />
          <span>{MONTHS[i][0]}</span>
        </div>
      ))}
    </div>
  );
}
