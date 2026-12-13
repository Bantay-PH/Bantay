import { useThree } from "@react-three/fiber";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useNavigationType, useSearchParams } from "react-router-dom";
import * as THREE from "three";
import { ArticleHtml } from "../components/Article";
import { Hud } from "../components/Hud";
import { splitArticle, useArticle } from "../lib/article";
import { SheetHandle, useSheet } from "../components/Sheet";
import { IS_PHONE, safeTop } from "../lib/device";
import { hasNavigated } from "../lib/navMemory";
import { EMBER, NEUTRAL, isErupting } from "../lib/data";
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
import { t, tx } from "../lib/i18n";
import { ShareButton } from "../components/ShareButton";
import { DayBars } from "../components/AirBars";
import type { AirBacktest, AirWatch } from "../lib/air";
import { AIR_CLASS, AIR_TINT, airAt, firesByTown, freshAir, gasNear, loadAirBacktest, loadAirWatch } from "../lib/air";
import type { HealthData } from "../lib/health";
import { facilityType, hazardFlags, loadHealth, nearestCare } from "../lib/health";
import { loadTownSlugs } from "../lib/towns";
import type { BenchLine } from "../lib/benchmarks";
import { nationalLines, useBenchmarks } from "../lib/benchmarks";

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
const MONTHS_LONG = [t("January"), t("February"), t("March"), t("April"), t("May"), t("June"), t("July"), t("August"), t("September"), t("October"), t("November"), t("December")];
const MONTHS = [t("Jan"), t("Feb"), t("Mar"), t("Apr"), t("May"), t("Jun"), t("Jul"), t("Aug"), t("Sep"), t("Oct"), t("Nov"), t("Dec")];
/* Flood causes come from the archive as written ("Heavy rain", "Heavy Rain", "Typhoon Parma"): the
   generic ones are looked up in sentence case, and anything without a translation shows as written. */
const causeText = (cause: string | null) => {
  if (cause == null) return t("Flood");
  const key = cause.charAt(0).toUpperCase() + cause.slice(1).toLowerCase();
  const s = t(key);
  return s === key ? cause : s;
};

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

/** The area lookup. On a town's own page (/town/<slug>) `townId` opens that town; choosing anything
    else from there moves on to /place, so the town address always shows that town.
    A town's page also has prewritten text (its past storms, earthquakes and floods, and links to its
    province and neighbours: src/lib/article.ts). The dossier shows it under the ratings; until the
    dossier is up it stays in the page for screen readers and search engines, so it is never missing. */
export function PlacePage({ townId, townSlug }: { townId?: number; townSlug?: string } = {}) {
  const { art } = useArticle(townSlug ? `/town/${townSlug}` : null);
  const townText = useMemo(() => (art ? splitArticle(art.html) : null), [art]);
  const [params, setSearch] = useSearchParams();
  const navigate = useNavigate();
  const setParams = useCallback((q: Record<string, string>, opts?: { replace?: boolean }) => {
    if (townId) navigate(`/place${Object.keys(q).length ? `?${new URLSearchParams(q)}` : ""}`, { replace: true });
    else setSearch(q, opts);
  }, [townId, navigate, setSearch]);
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
    document.title = t(PAGES.place.title);
    loadPlaces().then(setPlaces);
    loadMunis().then(setMunis);
  }, []);
  useEffect(() => {
    const m = townId ? munis?.get(townId) : null;
    if (m) document.title = t(PAGES.town.title, { town: m.name.replace(/^City of (.+)$/, "$1 City") });
  }, [townId, munis]);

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
    const m = munis.get(townId ?? Number(params.get("muni")));
    if (m && m.lat != null) {
      const p = places.find((x) => x.isMuni && x.muni === m.id);
      acquire(p ? placeTarget(p) : { name: m.name, sub: m.province ?? "", lat: m.lat, lon: m.lon, province: m.province ?? undefined, muni: m.id, scope: "muni", areaKm2: m.areaKm2 }, quickReturn);
    } else if (params.has("lat") && Number.isFinite(lat) && Number.isFinite(lon)) {
      acquire({ name: params.get("name") || t("Selected point"), sub: "", lat, lon, scope: "local" }, quickReturn);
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
    const name = best && km < 3 ? best.name : best ? t("{km} km from {place}", { km: km.toFixed(0), place: best.name }) : t("Selected point");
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
            <div className="eyebrow">{t("Area lookup")}</div>
            <h1 className="place-title">{t("Any place, every hazard.")}</h1>
            <p className="lede">{t("Search any city or town, or double-click the map, for its record of volcanic, earthquake, typhoon, flood and landslide hazards.")}</p>
          </>
        )}
        <div className="search-wrap">
          <input className="search" value={q} placeholder={t("Search a city, town or municipality…")} autoFocus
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
            <div className="acq-status">{phase === "locked" ? t("TARGET LOCKED") : phase === "descending" ? t("DESCENDING · RESOLVING") : t("ACQUIRING TARGET")}</div>
            <Scramble target={target} resolve={resolve} />
          </div>
        </div>
      )}

      {target && phase === "locked" && (
        <aside className={`dossier glass sheet ${sheet.state}`}>
          <SheetHandle sheet={sheet} label={t("hazard dossier")} />
          <div className="dz-head">
            <div>
              <div className="eyebrow">{t("Hazard dossier")}</div>
              {townId ? <h1>{target.name}</h1> : <h2>{target.name}</h2>}
              <div className="faint" style={{ fontSize: 12 }}>{target.sub}</div>
            </div>
            <div className="dz-actions">
              <ShareButton kind="place" compact get={() => ({ title: document.title,
                text: t("{place}: flood, landslide, typhoon, earthquake and volcano hazards in one place.", { place: target.name }) })} />
              <button className="btn" onClick={reset} aria-label={t("Close")}>×</button>
            </div>
          </div>
          {!report ? (
            <div className="dz-loading mono"><span>{t("ANALYZING HAZARD RECORDS…")}</span><i /></div>
          ) : (
            <Dossier r={report} name={target.name} more={townText?.more} />
          )}
        </aside>
      )}
      {art && !(target && phase === "locked" && report) && <ArticleHtml className="sr-only" html={art.html} />}
    </div>
  );
}

/* Which rows of a dossier are open, kept for the place while the tab lives, so coming back from a page
   the dossier linked to (typhoon tracks, the flood map) shows the same rows open. */
function useOpenRows(place: string) {
  const key = `bantay.dz-open:${place}`;
  const [open, setOpen] = useState<ReadonlySet<string>>(() => {
    try { return new Set(JSON.parse(sessionStorage.getItem(key) ?? "[]") as string[]); } catch { return new Set(); }
  });
  const toggle = useCallback((id: string) => setOpen((s) => {
    const n = new Set(s);
    if (n.has(id)) n.delete(id); else n.add(id);
    try { sessionStorage.setItem(key, JSON.stringify([...n])); } catch { /* private mode: not kept */ }
    return n;
  }), [key]);
  return { open, toggle };
}

/* One rating in the hazard profile: the whole row opens its detail underneath. */
function Level({ id, label, level, why, bench, open, onToggle, children }: {
  id: string; label: string; level: number; why: string; bench?: BenchLine | null; open: boolean; onToggle: (id: string) => void; children: React.ReactNode;
}) {
  return (
    <div className={`lvl${open ? " open" : ""}`}>
      <button type="button" className="lvl-btn" aria-expanded={open} aria-controls={`dz-${id}`} onClick={() => onToggle(id)}>
        <span className="lvl-top">
          <span>{label}</span>
          <span className="lvl-rate"><b style={{ color: level >= 3 ? "var(--ember-5)" : "var(--ink-1)" }}>{LEVELS[level]}</b><i className="chev" aria-hidden /></span>
        </span>
        <span className="lvl-bar">{[0, 1, 2, 3, 4].map((i) => <i key={i} style={{ background: i <= level ? levelColor(level) : "rgba(255,255,255,0.07)" }} />)}</span>
        <span className="lvl-why">{why}</span>
        {bench && <National b={bench} inButton />}
      </button>
      {open && (
        <div id={`dz-${id}`} className="lvl-detail">
          {bench && <p className="dz-nat">{bench.tipHead} · {bench.tip}</p>}
          {children}
        </div>
      )}
    </div>
  );
}

/* A row below the profile that opens on demand (air, nearest care, news), built like a rating row:
   a name, a value on the right and one short line under it. */
function Fold({ id, label, value, why, open, onToggle, children }: {
  id: string; label: string; value?: React.ReactNode; why?: string; open: boolean; onToggle: (id: string) => void; children: React.ReactNode;
}) {
  return (
    <div className={`lvl dz-fold${open ? " open" : ""}`}>
      <button type="button" className="lvl-btn" aria-expanded={open} aria-controls={`dz-${id}`} onClick={() => onToggle(id)}>
        <span className="lvl-top">
          <span>{label}</span>
          <span className="lvl-rate">{value != null && <b>{value}</b>}<i className="chev" aria-hidden /></span>
        </span>
        {why && <span className="lvl-why">{why}</span>}
      </button>
      {open && <div id={`dz-${id}`} className="lvl-detail">{children}</div>}
    </div>
  );
}

/* Where the place stands among all towns: one short label, the detail in its tooltip (and, in a rating
   row, at the top of the row's detail, since a label inside a button can't take keyboard focus). */
function National({ b, prefix, inButton }: { b: BenchLine; prefix?: string; inButton?: boolean }) {
  const lead = [prefix, b.scope].filter(Boolean).join(" · ");
  return (
    <span className="lvl-bench">
      <span className={`nat-label ${b.tone}`} tabIndex={inButton ? undefined : 0} data-tip-head={b.tipHead} data-tip={b.tip}>
        {lead && <>{lead} · </>}{b.label}
      </span>
    </span>
  );
}

function Dossier({ r, name, more }: { r: PlaceReport; name: string; more?: string }) {
  // links keep the place in view on the next page instead of resetting to the whole country,
  // and carry this lookup's address so that page can link straight back to it
  const loc = useLocation();
  const near = `near=${r.lat.toFixed(4)},${r.lon.toFixed(4)}&name=${encodeURIComponent(name)}&from=${encodeURIComponent(loc.pathname + loc.search)}`;
  const v0 = r.volcano.nearest[0];
  const ty = r.typhoon, q = r.quake, f = r.flood, l = r.landslide;
  const cityWide = r.scope === "muni" && !!r.muni;
  const fz = cityWide && f.city?.f100 ? f.city : { f100: f.noah100, f5: f.noah5, surge: f.surge };
  const lz: Shares | null = cityWide && l.city ? l.city : l.noah;
  // each reason is a whole sentence per case; separate facts are joined with " · "
  // One short line under each rating: what it means, in plain words. The definitions (0.5 m of water,
  // 100- and 5-year rain, intensity VI) and the rest of the figures are in the sections below, and the
  // scope note above says whether this is the whole town or 1 km around a spot.
  const floodWhy = fz.f100
    ? (fz.f5 && pct(fz.f5.med) !== "0%"
        ? t("{p100} of land can flood, {p5} every few years", { p100: pct(fz.f100.med), p5: pct(fz.f5.med) })
        : t("{p100} of land can flood", { p100: pct(fz.f100.med) }))
      + (fz.surge && fz.surge.low > 0.02 ? ` · ${t("{pct} in the storm-surge zone", { pct: pct(fz.surge.low) })}` : "")
    : f.share100 > 0.005 ? t("{pct} of nearby land can flood", { pct: pct(f.share100) }) : f.coastal && f.lowShare > 0.3 ? t("Low-lying coastal land, exposed to storm surge") : t("Little mapped flood area nearby");
  const slideWhy = (lz && (lz.low > 0.01 || cityWide)
    ? t("{pct} of land is landslide-prone", { pct: pct(lz.low) })
    : pct(l.steepShare) === "0%" ? t("No steep slopes nearby") : t("{pct} of land within 2 km steeper than 30°", { pct: pct(l.steepShare) }))
    + (l.events.length ? ` · ${l.events.length === 1 ? t("1 slide recorded nearby") : t("{n} slides recorded nearby", { n: l.events.length })}` : "");
  const shaking = q.strongCount === 0 ? t("No strong shaking since 1901")
    : q.strongCount === 1 ? t("Strong shaking once since 1901")
    : t("Strong shaking {n} times since 1901", { n: q.strongCount });
  const quakeWhy = q.fault ? `${shaking} · ${t("{name} {km} km away", { name: q.fault.unnamed ? t("Nearest active fault") : q.fault.name, km: q.fault.km.toFixed(0) })}` : shaking;
  const typhoonWhy = ty.tyCount === 0 ? t("No typhoon within 100 km since {year}", { year: ty.years.slice(0, 4) })
    : ty.tyCount === 1 ? t("1 typhoon within 100 km since {year}", { year: ty.years.slice(0, 4) })
    : t("{n} typhoons within 100 km since {year}", { n: ty.tyCount, year: ty.years.slice(0, 4) });
  const volcanoWhy = !v0 ? t("No active volcano nearby")
    : v0.inPdz ? t("{name} {km} km away, inside its Permanent Danger Zone", { name: v0.v.name, km: v0.km.toFixed(0) })
    : t("{name} {km} km away", { name: v0.v.name, km: v0.km.toFixed(0) });
  const floodDeaths = f.events.reduce((s, e) => s + (e.dead ?? 0), 0);
  // where this place stands among all Philippine towns, under each rating
  const bench = useBenchmarks();
  const nat = useMemo(() => (bench ? nationalLines(bench, r, name) : null), [bench, r, name]);
  const { open, toggle } = useOpenRows(`${r.lat.toFixed(4)},${r.lon.toFixed(4)}`);
  return (
    <div className="dz-body">
      <div className="dz-coords mono">
        {r.lat.toFixed(4)}°N {r.lon.toFixed(4)}°E{r.terrain ? ` · ${t("ELEV {m} M", { m: Math.round(r.terrain.elevation) })}` : ""}
      </div>
      {r.muni && (
        <div className="dz-scope">
          {cityWide
            ? tx("Flood and landslide ratings cover all of <b>{place}</b> ({area} km², outlined on the map).", { place: r.muni.name, area: Math.round(r.muni.areaKm2) })
            : tx("Ratings are for this spot (within 1 km). Part of <b>{place}</b>.", { place: r.muni.name })}
        </div>
      )}
      <section className="dz-sec dz-profile stagger" style={{ ["--i" as string]: 0 }}>
        <div className="eyebrow">{t("Hazard profile")}</div>
        <Level id="typhoon" label={t("Typhoon @hazard")} level={ty.level} why={typhoonWhy} bench={nat?.typhoon} open={open.has("typhoon")} onToggle={toggle}>
            <div className="dz-stats">
              <div><b>{ty.tyCount}</b><span>{t("typhoons within 100 km")}</span></div>
              <div><b>{ty.perDecade.toFixed(1)}</b><span>{t("per decade")}</span></div>
              <div><b>{fmtPct(ty.pYear)}</b><span>{t("chance in any year")}</span></div>
            </div>
            {ty.strongest && <p>{tx("Strongest: <b>{storm}</b>, {season}, about {kmh} km/h, {km} km away.", { storm: stormLabel(ty.strongest.storm), season: ty.strongest.storm.season, kmh: ktToKmh(ty.strongest.wind), km: ty.strongest.km.toFixed(0) })}</p>}
            {ty.months.some((m) => m > 0) && <MonthStrip months={ty.months} />}
            {ty.recent.length > 0 && <p className="faint">{t("Most recent: {storms}", { storms: ty.recent.map((p) => `${stormLabel(p.storm)} ${p.storm.season}`).join(" · ") })}</p>}
            <Link to={`/typhoons?${near}`} className="dz-link">{t("Typhoon tracks near {name} →", { name })}</Link>
        </Level>
        <Level id="flood" label={t("Flooding")} level={f.level} why={floodWhy} bench={nat?.flood} open={open.has("flood")} onToggle={toggle}>
            {fz.f100 ? (
              <div className="dz-stats">
                <div><b>{fz.f5 ? pct(fz.f5.med) : "n/a"}</b><span>{t("floods 0.5 m+ in a 5-year rain (frequent)")}</span></div>
                <div><b>{pct(fz.f100.med)}</b><span>{t("in a 100-year rain · {pct} deeper than 1.5 m", { pct: pct(fz.f100.high) })}</span></div>
                <div><b>{fz.surge ? pct(fz.surge.low) : "n/a"}</b><span>{t("in the worst-case storm-surge zone (> 4 m)")}</span></div>
              </div>
            ) : (
              <div className="dz-stats">
                <div><b>{pct(f.share10)}</b><span>{t("floods in a 10-year river flood")}</span></div>
                <div><b>{pct(f.share100)}</b><span>{f.depth100 ? t("in a 100-year flood · up to {depth} m", { depth: f.depth100.toFixed(1) }) : t("in a 100-year flood")}</span></div>
                <div><b>{r.terrain ? pct(f.lowShare) : "n/a"}</b><span>{t("below 5 m elevation")}</span></div>
              </div>
            )}
            {!cityWide && r.muni && f.city?.f100 && (
              <p>{t("Across {place} as a whole, {pct} of land floods 0.5 m+ in a 100-year rain.", { place: r.muni.name, pct: pct(f.city.f100.med) })}</p>
            )}
            <p className="faint" style={{ fontSize: 11 }}>{f.source === "NOAH" ? t("UP NOAH flood & storm-surge hazard maps (LiDAR/IfSAR, ODbL).") : t("Copernicus/JRC global river-flood maps (NOAH data not available here).")}</p>
            {f.coastal && <p>{f.lowShare > 0.3 ? t("Coastal and low-lying: exposed to storm surge in strong typhoons (Tacloban, 2013).") : t("Coastal location; most nearby land sits above typical surge levels.")}</p>}
            {f.rain && (
              <p>{tx("Heaviest rain on record here: <b>{mm} mm</b> in a day ({date}). About {days} days a year bring 100 mm or more; {annual} mm falls in a typical year.", { mm: Math.round(f.rain.maxDay.mm), date: f.rain.maxDay.date, days: f.rain.heavyDaysPerYear.toFixed(1), annual: Math.round(f.rain.annualMm).toLocaleString() })}</p>
            )}
            {f.events.length > 0 && (
              <>
                <p>{f.eventYears
                  ? floodDeaths
                    ? tx("<b>{n}</b> large regional floods recorded over this area ({years}), {deaths} deaths across those events:", { n: f.events.length, years: f.eventYears, deaths: floodDeaths.toLocaleString() })
                    : tx("<b>{n}</b> large regional floods recorded over this area ({years}):", { n: f.events.length, years: f.eventYears })
                  : floodDeaths
                    ? tx("<b>{n}</b> large regional floods recorded over this area, {deaths} deaths across those events:", { n: f.events.length, deaths: floodDeaths.toLocaleString() })
                    : tx("<b>{n}</b> large regional floods recorded over this area:", { n: f.events.length })}</p>
                <ul className="dz-events">
                  {f.events.slice(0, 5).map((e) => (
                    <li key={e.id}>
                      <span className="mono">{e.began.slice(0, 7)}</span>
                      <span>{causeText(e.cause)}</span>
                      <span className="faint">{[e.dead ? t("{n} dead", { n: e.dead.toLocaleString() }) : null, e.displaced ? t("{n} displaced", { n: fmtCount(e.displaced) }) : null].filter(Boolean).join(" · ")}</span>
                    </li>
                  ))}
                </ul>
                <p className="faint" style={{ fontSize: 11 }}>{t("Dartmouth Flood Observatory archive. Outlines show the wider region affected, not street-level inundation.")}</p>
              </>
            )}
            <Link to={r.muni ? `/floods?town=${r.muni.id}` : "/floods"} className="dz-link">{r.muni ? t("{place} on the flood map and rain watch →", { place: r.muni.name }) : t("Flood maps and rain watch →")}</Link>
        </Level>
        <Level id="landslide" label={t("Landslide")} level={l.level} why={slideWhy} bench={nat?.landslide} open={open.has("landslide")} onToggle={toggle}>
            <div className="dz-stats">
              <div><b>{lz ? pct(lz.low) : `${Math.round(l.steepShare * 100)}%`}</b><span>{!lz ? t("steeper than 30° (within 2 km)")
                : cityWide ? t("mapped landslide-prone across {place} · {pct} high", { place: r.muni!.name, pct: pct(lz.high) })
                : t("mapped landslide-prone within 1 km · {pct} high", { pct: pct(lz.high) })}</span></div>
              <div><b>{Math.round(l.maxSlope)}°</b><span>{t("steepest slope · {pct} over 30°", { pct: pct(l.steepShare) })}</span></div>
              <div><b>{l.events.length}</b><span>{l.deaths ? t("recorded slides within 25 km · {n} deaths", { n: l.deaths }) : t("recorded slides within 25 km")}</span></div>
            </div>
            {((cityWide ? l.cityDebris : l.debris) ?? 0) > 0.01 && <p>{tx("Part of this area sits on a mapped <b>debris-flow or alluvial-fan</b> zone, where mudflows can run out from the mountains.")}</p>}
            {l.events.slice(0, 3).map((e, i) => (
              <p key={i} className="faint">{e.date} · {e.title}{e.fatalities ? ` · ${t("{n} deaths", { n: e.fatalities })}` : ""}{e.trigger ? ` · ${t(e.trigger.replace(/_/g, " "))}` : ""}</p>
            ))}
        </Level>
        <Level id="quake" label={t("Earthquake")} level={q.level} why={quakeWhy} bench={nat?.quake} open={open.has("quake")} onToggle={toggle}>
            <div className="dz-stats">
              <div><b>{q.strongCount}</b><span>{t("strong shaking (VI+) since 1901")}</span></div>
              <div><b>{q.recentM4}</b><span>{t("M4+ within 50 km since 2018")}</span></div>
              <div><b>{q.fault ? `${q.fault.km.toFixed(0)} km` : "n/a"}</b><span>{q.fault ? t("to {fault} (~M{mag})", { fault: q.fault.name, mag: q.fault.mmax }) : t("no mapped fault")}</span></div>
            </div>
            {nat?.fault && <National b={nat.fault} prefix={t("Nearest active fault")} />}
            {q.strong.slice(0, 3).map((e, i) => (
              <p key={i} className="faint">{t("{year} · M{mag} {place} · est. intensity {mmi} ({label})", { year: e.time.slice(0, 4), mag: e.mag.toFixed(1), place: e.place.replace(/, Philippines$/, ""), mmi: roman(e.mmi), label: MMI_LABEL[Math.round(e.mmi)] ?? "" })}</p>
            ))}
            <Link to={`/earthquakes?${near}`} className="dz-link">{t("Earthquakes near {name} →", { name })}</Link>
        </Level>
        <Level id="volcano" label={t("Volcanic")} level={r.volcano.level} why={volcanoWhy} bench={nat?.volcano} open={open.has("volcano")} onToggle={toggle}>
            {r.volcano.nearest.map((n) => (
              <p key={n.v.slug}><Link to={`/volcano/${n.v.slug}`} className="dz-link inline">{n.v.name}</Link> · {n.km.toFixed(0)} km
                {isErupting(n.v) ? ` · ${t("Erupting now")}` : n.v.monitored ? ` · ${t("risk index {score} ({band})", { score: Math.round(n.v.risk.score), band: LEVELS[n.v.risk.bandIndex] })}` : ""}{n.inPdz ? ` · ${t("inside the danger zone")}` : ""}</p>
            ))}
        </Level>
      </section>

      <section className="dz-sec dz-more stagger" style={{ ["--i" as string]: 1 }}>
        <AirSection r={r} open={open.has("air")} onToggle={toggle} />
        <CareSection r={r} open={open.has("care")} onToggle={toggle} />
        {r.news.length > 0 && (
          <Fold id="news" label={t("In the news")} value={r.news.length} why="GMA News Online" open={open.has("news")} onToggle={toggle}>
            {r.news.map((n) => <p key={n.link}><a href={n.link} target="_blank" rel="noreferrer" className="dz-link inline">{n.title} ↗</a></p>)}
            <p className="faint" style={{ fontSize: 11 }}>{t("Headlines © GMA Network, linked to the original.")}</p>
          </Fold>
        )}
      </section>

      {more && <ArticleHtml className="dz-art stagger" html={more} />}

      {r.muni && r.scope === "muni" && <EmbedLink muni={r.muni.id} name={r.muni.name} />}

      <p className="dz-note">{t("Indicators from public data. Flood, storm-surge and landslide hazard: UP NOAH / DOST (ODbL), with Copernicus/JRC as fallback. Typhoons: IBTrACS. Rainfall: Open-Meteo / ERA5. Landslides: NASA Global Landslide Catalog. Earthquakes: USGS, PHIVOLCS, GEM. Terrain: AWS. For official assessments use PHIVOLCS HazardHunterPH, MGB geohazard maps and PAGASA.")}</p>
    </div>
  );
}

function MonthStrip({ months }: { months: number[] }) {
  const max = Math.max(...months, 1);
  return (
    <div className="mstrip" role="img" aria-label={t("Typhoons by month")}>
      {months.map((m, i) => (
        <div key={i} data-tip-head={MONTHS_LONG[i]} data-tip={m === 1 ? t("{n} typhoon within 100 km since 1980", { n: m }) : t("{n} typhoons within 100 km since 1980", { n: m })}>
          <i style={{ height: `${(m / max) * 100}%`, background: m ? EMBER[3] : "transparent" }} />
          <span>{MONTHS[i][0]}</span>
        </div>
      ))}
    </div>
  );
}

/* Air at the place: the model's fine-particle outlook, fires seen in the town, and any volcano close
   enough for its gas to matter. Unlike the ratings above, this is today's conditions, not a long-term level. */
function AirSection({ r, open, onToggle }: { r: PlaceReport; open: boolean; onToggle: (id: string) => void }) {
  const [watch, setWatch] = useState<AirWatch | null>(null);
  const [test, setTest] = useState<AirBacktest | null>(null);
  const [munis, setMunis] = useState<Map<number, Muni> | null>(null);
  useEffect(() => {
    loadAirWatch().then((w) => setWatch(freshAir(w))).catch(() => null);
    loadAirBacktest().then(setTest).catch(() => null);
    loadMunis().then(setMunis);
  }, []);
  const air = watch?.air, gas = watch?.gas, fires = watch?.fires;
  const now = air ? airAt(air, r.lat, r.lon, air.today) : null;
  const fire = useMemo(() => (fires && munis && r.muni ? firesByTown(fires, munis).find((f) => f.muni.id === r.muni!.id) : undefined), [fires, munis, r.muni]);
  const near = gas ? gasNear(gas, test, r.lat, r.lon) : [];
  if (!watch || (!now && !near.length && !fires)) return null;
  return (
    <Fold id="air" label={t("Air")} value={now ? AIR_CLASS[now.cls] : null} why={t("Haze, fires and volcanic gas")} open={open} onToggle={onToggle}>
      {air && now && (
        <>
          <p><i className="air-chip" style={{ background: AIR_TINT[now.cls] }} />{tx("Fine particles (PM2.5) today: <b>{pm} µg/m³</b>, {level}.", { pm: now.mean, level: AIR_CLASS[now.cls] })}
            {" "}<span className="faint">{t("A model estimate for the 45 km square around this place.")}</span></p>
          <DayBars air={air} lat={r.lat} lon={r.lon} day={air.today} />
        </>
      )}
      {near.map(({ v, km, share, downwindToday }) => (
        <p key={v.slug}>
          {tx("<a>{name}</a> is {km} km away and releasing {so2} tonnes of sulfur dioxide a day.", { name: v.name, km: Math.round(km), so2: v.so2.toLocaleString() },
            { a: (c) => <Link to={`/air?volcano=${v.slug}`} className="dz-link inline">{c}</Link> })}
          {share != null && <>{" "}{t("Its plume has drifted this way in {pct} of the bulletins that recorded a direction.", { pct: `${Math.round(share * 100)}%` })}</>}
          {" "}{downwindToday ? t("Today the wind is carrying its gas this way.") : t("Today the wind is carrying its gas another way.")}
        </p>
      ))}
      {fires && r.muni && (
        <p>{fire ? (fire.n === 1 ? t("{n} fire was detected from space in {place} in the last 7 days.", { n: fire.n, place: r.muni.name }) : t("{n} fires were detected from space in {place} in the last 7 days.", { n: fire.n, place: r.muni.name }))
          : t("No fires were detected from space in {place} in the last 7 days.", { place: r.muni.name })}</p>
      )}
      <Link to={r.muni ? `/air?town=${r.muni.id}` : "/air"} className="dz-link">{t("Haze map, fires and volcanic gas →")}</Link>
    </Fold>
  );
}

/* The nearest care from the place: hospitals by level and the nearest government hospital, in a straight
   line, with any hazard the hospital itself sits in. Road travel can be much longer. */
function CareSection({ r, open, onToggle }: { r: PlaceReport; open: boolean; onToggle: (id: string) => void }) {
  const [data, setData] = useState<HealthData | null>(null);
  useEffect(() => { loadHealth().then(setData).catch(() => null); }, []);
  const care = useMemo(() => (data ? nearestCare(data.facilities, r.lat, r.lon) : null), [data, r.lat, r.lon]);
  if (!data || !care || !care.anyHospital) return null;
  const rows = [
    [t("Nearest hospital or infirmary"), care.anyHospital],
    [t("Nearest level 2 or 3 hospital"), care.level2],
    [t("Nearest level 3 hospital"), care.level3],
    [t("Nearest government hospital"), care.publicHospital],
  ] as const;
  const seen = new Set<number>();
  return (
    <Fold id="care" label={t("Nearest hospital or infirmary")} why={care.anyHospital.f.name} open={open} onToggle={onToggle}
      value={`${care.anyHospital.km < 10 ? care.anyHospital.km.toFixed(1) : Math.round(care.anyHospital.km)} km`}>
      {rows.map(([label, x]) => {
        if (!x) return null;
        const again = seen.has(x.f.i);
        seen.add(x.f.i);
        const flags = hazardFlags(x.f);
        return (
          <p key={label}>
            <span className="faint">{label}: </span>
            {again ? <span className="faint">{t("the same")}</span> : (
              <>
                <Link to={`/health?facility=${encodeURIComponent(x.f.osm ?? String(x.f.i))}`} className="dz-link inline">{x.f.name}</Link>
                {" "}<span className="faint">{t("{type}, {km} km", { type: facilityType(x.f), km: x.km < 10 ? x.km.toFixed(1) : Math.round(x.km) })}</span>
                {flags.length > 0 && <>{" "}<span style={{ color: "var(--ember-5)" }}>· {flags.join(", ")}</span></>}
              </>
            )}
          </p>
        );
      })}
      <p className="faint" style={{ fontSize: 11 }}>{t("Road distance is longer, and a hospital's level says what care it can give, not whether it has room. Hospital positions © OpenStreetMap contributors; levels from PhilHealth.")}</p>
      <Link to={r.muni ? `/health?town=${r.muni.id}` : "/health"} className="dz-link">{t("Hospitals and health centres on the map →")}</Link>
    </Fold>
  );
}

/* A link to /widgets for this town's hazard card, for people who run a website there. */
function EmbedLink({ muni, name }: { muni: number; name: string }) {
  const [slug, setSlug] = useState<string | null>(null);
  useEffect(() => { loadTownSlugs().then((m) => setSlug(Object.keys(m).find((k) => m[k] === muni) ?? null)).catch(() => null); }, [muni]);
  if (!slug) return null;
  return (
    <section className="dz-sec stagger" style={{ ["--i" as string]: 7 }}>
      <Link to={`/widgets?town=${slug}`} className="dz-link">{t("Put {name}'s hazard card on your website →", { name: name.replace(/^City of (.+)$/, "$1 City") })}</Link>
    </section>
  );
}
