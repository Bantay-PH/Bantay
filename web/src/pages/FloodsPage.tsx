import { useFrame, useThree } from "@react-three/fiber";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import * as THREE from "three";
import { Hud } from "../components/Hud";
import { EMBER } from "../lib/data";
import { IS_PHONE } from "../lib/device";
import { fmtDate } from "../lib/format";
import type { FloodEvent, FloodWatch, Muni, NoahLayer, WatchProvince } from "../lib/hazards";
import {
  LEVELS, RAIN_CLASS, WATCH_STALE_HOURS, floodKm2, loadFloodEvents, loadFloodWatch, loadMuniShape, loadMunis, loadNoah, muniAt, muniFloodLevel,
  rainClass, watchAgeHours, watchByProvince, watchTown,
} from "../lib/hazards";
import PAGES from "../lib/pages.json";
import { useSize } from "../lib/useSize";
import { GeoOutline } from "../three/GeoOutline";
import { MapStage, useMap, type MapApi } from "../three/MapStage";
import { RAIN_TINT, RainLayer } from "../three/RainLayer";
import { LabelProjector, labelRef, useLabelRefs, type LabelAnchor, type LabelRefs } from "../three/ScreenLabels";
import { TerrainOverlay, mercatorTexture } from "../three/TerrainOverlay";

type LayerKey = Extract<NoahLayer, "flood100" | "flood5" | "surge4">;
const LAYERS: { key: LayerKey; label: string; long: string; tip: string }[] = [
  { key: "flood100", label: "100-year rain", long: "a 100-year rain",
    tip: "Where water reaches in rain so heavy it has a 1 in 100 chance in any year. The fullest picture of flood-prone land." },
  { key: "flood5", label: "5-year rain", long: "a 5-year rain",
    tip: "Where water reaches in rain with a 1 in 5 chance in any year: the places that flood often." },
  { key: "surge4", label: "Storm surge", long: "a severe storm surge",
    tip: "Where the sea comes ashore in a storm surge higher than 4 m, the worst class in the UP NOAH advisories." },
];
/** flood-prone land, shallow to deep: the site's orange, brightening so deep water stands out on a dark map */
const HAZARD_RAMP: [string, string, string, string] = ["#8c3a12", "#e2621b", "#ff9d45", "#ffe3b0"];

const R = 6378137;
const pct = (v: number) => `${v >= 0.995 ? 100 : v < 0.005 && v > 0 ? "<1" : Math.round(v * 100)}%`;
/** "fell Mon 30 Nov" or "forecast Thu 3 Dec": rain already down reads differently from rain to come */
const whenRain = (t: { day: string; fell: boolean }, short = false) =>
  short ? `${t.fell ? "fell " : ""}${weekday(t.day).split(" ")[0]}` : `${t.fell ? "fell" : "forecast"} ${weekday(t.day)}`;
const weekday = (iso: string) => new Date(`${iso}T12:00:00+08:00`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "Asia/Manila" });
const provinceOf = (m: Muni) => (m.province ?? "").replace(/^NCR,.*$/, "Metro Manila");
const eventSpan = (e: FloodEvent) => (e.ended && e.ended !== e.began ? `${fmtDate(e.began)} to ${fmtDate(e.ended)}` : fmtDate(e.began));
/** The archive mixes "Tropical Cyclone" and "Tropical cyclone"; generic causes read in sentence case, named storms as written. */
const causeLabel = (e: FloodEvent) => {
  const c = (e.cause ?? "").trim();
  if (!c) return "Flood";
  return /^(tropical cyclone|tropical storm|heavy rain|monsoonal rain|torrential rain|typhoon|brief torrential rain)$/i.test(c) ? c[0].toUpperCase() + c.slice(1).toLowerCase() : c;
};
const eventDays = (e: FloodEvent) => (e.ended ? Math.max(1, Math.round((new Date(e.ended).getTime() - new Date(e.began).getTime()) / 86400e3) + 1) : null);
const monthYear = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-GB", { month: "short", year: "numeric" });
const people = (n: number | null) => (n == null ? "n/a" : n >= 1e6 ? `${(n / 1e6).toFixed(1)} million` : n.toLocaleString());

type Selection = { kind: "town"; muni: Muni } | { kind: "flood"; event: FloodEvent } | { kind: "province"; p: WatchProvince } | null;
type ListKey = "watch" | "towns" | "floods";

/* A click or tap on the map (not a drag) reports the point's latitude and longitude. */
function MapPick({ onPick }: { onPick: (lat: number, lon: number) => void }) {
  const { terrain, frame } = useMap();
  const { gl, camera } = useThree();
  useEffect(() => {
    const el = gl.domElement;
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), hit = new THREE.Vector3(), ray = new THREE.Raycaster();
    let down: { x: number; y: number } | null = null;
    const onDown = (e: PointerEvent) => { down = { x: e.clientX, y: e.clientY }; };
    const onUp = (e: PointerEvent) => {
      if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) { down = null; return; }
      down = null;
      const r = el.getBoundingClientRect();
      ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
      if (!ray.ray.intersectPlane(plane, hit)) return;
      const u = hit.x / frame.sizeX + 0.5, v = hit.z / frame.sizeZ + 0.5;
      if (u < 0 || u > 1 || v < 0 || v > 1) return;
      const mx = terrain.merc.x0 + u * (terrain.merc.x1 - terrain.merc.x0), my = terrain.merc.y1 - v * (terrain.merc.y1 - terrain.merc.y0);
      onPick((Math.atan(Math.sinh(my / R)) * 180) / Math.PI, (mx / R) * (180 / Math.PI));
    };
    el.addEventListener("pointerdown", onDown);
    el.addEventListener("pointerup", onUp);
    return () => { el.removeEventListener("pointerdown", onDown); el.removeEventListener("pointerup", onUp); };
  }, [gl, camera, terrain, frame, onPick]);
  return null;
}

/* The flood-prone land of the chosen hazard map, painted onto the terrain. */
function HazardLayer({ layer, on }: { layer: LayerKey; on: boolean }) {
  const [grid, setGrid] = useState<{ key: LayerKey; tex: THREE.DataTexture; box: { west: number; east: number; south: number; north: number } } | null>(null);
  useEffect(() => {
    let live = true;
    loadNoah(layer).then((g) => {
      if (!live || !g) return;
      const { meta, data } = g, plane = meta.width * meta.height;
      const k = IS_PHONE ? 2 : 1; // half resolution on phones: a quarter of the memory
      const w = Math.floor(meta.width / k), h = Math.floor(meta.height / k);
      // value: how much of the cell floods and how deep, as one number (low + medium + high shares)
      const cell = (i: number) => data[i] + data[plane + i] + data[2 * plane + i];
      const tex = mercatorTexture(meta, w, h, (x, y) => {
        const i = y * k * meta.width + x * k;
        // phones: each texel is the mean of its 2 x 2 block, so the coarser grid stays smooth
        return (k === 1 ? cell(i) : (cell(i) + cell(i + 1) + cell(i + meta.width) + cell(i + meta.width + 1)) / 4) * 0.85;
      });
      setGrid((old) => { old?.tex.dispose(); return { key: layer, tex, box: meta }; });
    });
    return () => { live = false; };
  }, [layer]);
  useEffect(() => () => grid?.tex.dispose(), []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!grid) return null;
  return <TerrainOverlay slot="A" texture={on && grid.key === layer ? grid.tex : null} box={grid.box} ramp={HAZARD_RAMP} dim={0.75} />;
}

function WatchLabels({ provinces, refs }: { provinces: WatchProvince[]; refs: LabelRefs }) {
  const { project } = useMap();
  const anchors = useMemo<LabelAnchor[]>(() => provinces.map((p, i) => {
    const q = project(p.lon, p.lat);
    return { id: `w${i}`, pos: [q.x, 0.2, q.z], box: "above", yields: i > 0 };
  }), [provinces, project]);
  return <LabelProjector anchors={anchors} refs={refs} />;
}

/* Keeps a muni outline loaded for the selected town. */
function TownOutline({ id }: { id: number }) {
  const [rings, setRings] = useState<[number, number][][] | null>(null);
  useEffect(() => {
    let live = true;
    setRings(null);
    loadMuniShape(id).then((r) => live && setRings(r)).catch(() => null);
    return () => { live = false; };
  }, [id]);
  return rings ? <GeoOutline rings={rings} /> : null;
}

function Spin() { useFrame(() => null); return null; } // keeps the canvas ticking while overlays fade

export function FloodsPage() {
  const [munis, setMunis] = useState<Map<number, Muni> | null>(null);
  const [events, setEvents] = useState<FloodEvent[]>([]);
  const [watch, setWatch] = useState<FloodWatch | null>(null);
  const [layer, setLayer] = useState<LayerKey>("flood100");
  const [showHazard, setShowHazard] = useState(true);
  const [showRain, setShowRain] = useState(true);
  const [list, setList] = useState<ListKey>("towns");
  const [sel, setSel] = useState<Selection>(null);
  const [more, setMore] = useState(false);
  const [ready, setReady] = useState(false);
  const [params] = useSearchParams();
  const map = useRef<MapApi>(null);
  const canvasBox = useRef<HTMLDivElement>(null);
  const refs = useLabelRefs();

  useEffect(() => {
    document.title = PAGES.floods.title;
    window.scrollTo(0, 0);
    loadMunis().then(setMunis);
    loadFloodEvents().then((d) => setEvents(d.events)).catch(() => null);
    loadFloodWatch().then((w) => { if (watchAgeHours(w) <= WATCH_STALE_HOURS) setWatch(w); }).catch(() => null);
  }, []);

  const provinces = useMemo(() => (watch && munis ? watchByProvince(watch, munis) : []), [watch, munis]);
  const heavyTowns = provinces.reduce((s, p) => s + p.heavy.length, 0);
  const proneTowns = provinces.reduce((s, p) => s + p.prone.length, 0);
  const moderateTowns = provinces.reduce((s, p) => s + p.towns.length - p.heavy.length, 0);
  // open on the rain watch whenever heavy rain is forecast
  const opened = useRef(false);
  useEffect(() => { if (!opened.current && provinces.length) { opened.current = true; setList("watch"); } }, [provinces]);

  const ranked = useMemo(() => {
    if (!munis) return [];
    return [...munis.values()].filter((m) => m[layer] && m.areaKm2 >= 5).sort((a, b) => b[layer]![1] - a[layer]![1]);
  }, [munis, layer]);
  const proneCount = useMemo(() => (munis ? [...munis.values()].filter((m) => muniFloodLevel(m) >= 3).length : 0), [munis]);
  const worst = useMemo(() => [...events].sort((a, b) => (b.displaced ?? 0) - (a.displaced ?? 0) || (b.dead ?? 0) - (a.dead ?? 0)), [events]);
  const townWatch = useMemo(() => new Map((watch?.towns ?? []).map((t) => [t[0], t])), [watch]);

  const freeArea = () => {
    const box = canvasBox.current?.getBoundingClientRect();
    const panel = document.querySelector(".fl-panel")?.getBoundingClientRect();
    if (!box || window.innerWidth <= 720) return { left: 18, right: 18, top: 70, bottom: 30 };
    return { left: panel ? panel.right - box.left + 32 : 40, right: 48, top: 110, bottom: 230 };
  };
  const fit = (pts: { lat: number; lon: number }[], tiltDeg = 34) => map.current?.fitPoints(pts, { tiltDeg, azimuthDeg: 10, seconds: 1.6, padding: freeArea() });
  const toTop = () => { if (window.scrollY > 40) window.scrollTo({ top: 0, behavior: "smooth" }); };

  const pickTown = useCallback((m: Muni) => {
    setSel({ kind: "town", muni: m });
    toTop();
    const [w, s, e, n] = m.bbox ?? [m.lon - 0.05, m.lat - 0.05, m.lon + 0.05, m.lat + 0.05];
    const padLat = Math.max(0.03, (n - s) * 0.35), padLon = Math.max(0.03, (e - w) * 0.35);
    fit([{ lat: s - padLat, lon: w - padLon }, { lat: n + padLat, lon: e + padLon }, { lat: s - padLat, lon: e + padLon }, { lat: n + padLat, lon: w - padLon }], 40);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const pickFlood = (ev: FloodEvent) => {
    setSel({ kind: "flood", event: ev });
    toTop();
    fit(ev.rings.flat().map(([lon, lat]) => ({ lat, lon })), 28);
  };
  const pickProvince = (p: WatchProvince) => {
    setSel({ kind: "province", p });
    toTop();
    const pad = 0.12;
    fit(p.towns.flatMap((t) => [{ lat: t.muni.lat - pad, lon: t.muni.lon - pad }, { lat: t.muni.lat + pad, lon: t.muni.lon + pad }]));
  };
  const close = () => { setSel(null); map.current?.home(1.4); };
  const onMapPick = useCallback((lat: number, lon: number) => { muniAt(lat, lon).then((m) => { if (m) pickTown(m); }); }, [pickTown]);

  // deep links: /floods?town=<id> or ?province=<name> (from the home page)
  const linked = useRef(false);
  useEffect(() => {
    if (linked.current || !ready || !munis) return;
    const town = Number(params.get("town")), prov = params.get("province");
    if (town && munis.get(town)) { linked.current = true; pickTown(munis.get(town)!); }
    else if (prov && provinces.length) { linked.current = true; const p = provinces.find((x) => x.province === prov); if (p) pickProvince(p); }
  }, [ready, munis, provinces, params]); // eslint-disable-line react-hooks/exhaustive-deps

  const L = LAYERS.find((l) => l.key === layer)!;
  const labelled = sel ? [] : provinces.filter((p) => p.heavy.length).slice(0, IS_PHONE ? 3 : 5);
  const top = heavyTowns > 0;

  return (
    <div className="vpage floods">
      <section className="vhero">
        <div className="vhero-canvas" ref={canvasBox}>
          <MapStage ref={map} fixed={false} onReady={() => setReady(true)}>
            <Spin />
            <HazardLayer layer={layer} on={showHazard} />
            {watch && <RainLayer watch={watch} on={showRain} dim={0.75} />}
            <MapPick onPick={onMapPick} />
            {sel?.kind === "town" && <TownOutline id={sel.muni.id} />}
            {sel?.kind === "flood" && <GeoOutline rings={sel.event.rings} color={EMBER[4]} />}
            <WatchLabels provinces={showRain ? labelled : []} refs={refs} />
          </MapStage>
          <div className="labels-layer local">
            {showRain && labelled.map((p, i) => (
              <div key={p.province} ref={labelRef(refs, `w${i}`)} className="label-anchor">
                <button className="map-label rain-label" onClick={() => pickProvince(p)}>
                  <span>{p.province}</span>
                  <b className="wide" style={{ background: RAIN_TINT[rainClass(p.mm)] }}>{p.mm} mm</b>
                </button>
              </div>
            ))}
          </div>
        </div>
        <div className="vhero-shade" />
        <Hud label={`FLOODS · UP NOAH HAZARD MAPS · ${watch ? `RAIN WATCH ${fmtDate(watch.generatedAt.slice(0, 10)).toUpperCase()}` : "RAIN WATCH UNAVAILABLE"}`} />

        <aside className="fl-panel ty-panel glass fade-in">
          <div className="eyebrow">Floods · hazard maps, history and rain watch</div>
          <h1 className="ty-title">Floods</h1>
          <div className="hz-stats" style={{ marginTop: 4 }}>
            <div><b className="tabular">{proneCount || "…"}</b><span data-tip="Cities and municipalities rated High or Very high for flooding from the UP NOAH maps, on the same scale as the area lookup.">flood-prone towns</span></div>
            <div><b className="tabular">{events.length || "…"}</b><span>major floods, 1985 to 2021</span></div>
          </div>

          {watch ? (
            <button className={`hz-alert ${top ? "" : "calm"}`} onClick={() => setList("watch")}>
              <span className="mono">{top ? "Heavy rain · fallen or forecast" : moderateTowns ? "Moderate rain · fallen or forecast" : "No heavy rain"}</span>
              {top ? (
                <b>{heavyTowns.toLocaleString()} {heavyTowns === 1 ? "town has" : "towns have"} 50 mm or more in a day; {proneTowns.toLocaleString()} {proneTowns === 1 ? "is" : "are"} flood-prone.</b>
              ) : moderateTowns ? (
                <span>{moderateTowns.toLocaleString()} towns have 30 to 50 mm in a day, from yesterday through {weekday(watch.days[watch.days.length - 1])}. None reaches 50 mm.</span>
              ) : <span>No town has 30 mm or more in a day, from yesterday through {weekday(watch.days[watch.days.length - 1])}. Checked every 6 hours.</span>}
            </button>
          ) : (
            <div className="hz-alert calm" style={{ cursor: "default" }}>
              <span className="mono">Rain watch unavailable</span>
              <span>The latest forecast could not be loaded. Hazard maps and history below are unaffected.</span>
            </div>
          )}
          {watch?.alerts.map((a) => (
            <a key={a.id} className="hz-alert" href={a.url ?? "https://www.gdacs.org"} target="_blank" rel="noreferrer">
              <span className="mono">GDACS flood alert{a.alert ? ` · ${a.alert}` : ""}</span>
              <b>{a.name}{a.severity ? ` · ${a.severity}` : ""} ↗</b>
            </a>
          ))}

          <div className="eyebrow" style={{ marginTop: 14 }}>Hazard map</div>
          <div className="seg" style={{ marginTop: 6 }}>
            {LAYERS.map((l) => <button key={l.key} className={layer === l.key ? "on" : ""} onClick={() => { setLayer(l.key); setShowHazard(true); }} data-tip-head={l.label} data-tip={l.tip}>{l.label}</button>)}
          </div>
          <div className="toggles fl-toggles">
            <label><input type="checkbox" checked={showHazard} onChange={(e) => setShowHazard(e.target.checked)} /> Flood-prone land
              <span className="fl-ramp" aria-hidden>{HAZARD_RAMP.map((c) => <i key={c} style={{ background: c }} />)}</span><span className="faint">shallow to deep</span></label>
            {watch && <label><input type="checkbox" checked={showRain} onChange={(e) => setShowRain(e.target.checked)} /> Rain, fallen or forecast
              <span className="fl-ramp rain" aria-hidden>{RAIN_TINT.slice(1).map((c) => <i key={c} style={{ ["--c" as string]: c }} />)}</span><span className="faint">30, 50, 100, 200 mm</span></label>}
          </div>

          <div className="seg fl-tabs" role="tablist">
            {([["watch", "Rain watch"], ["towns", "Flood-prone towns"], ["floods", "Past floods"]] as [ListKey, string][]).map(([k, label]) => (
              <button key={k} role="tab" aria-selected={list === k} className={list === k ? "on" : ""} onClick={() => { setList(k); setMore(false); }}>{label}</button>
            ))}
          </div>

          {list === "watch" && (watch ? (provinces.length ? (
            <>
              <p className="fl-note">Each province's wettest day from yesterday through {weekday(watch.days[watch.days.length - 1])}: rain already fallen or still forecast.
                A rain watch, not a flood forecast. Updated {new Date(watch.generatedAt).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Manila" })} PHT.</p>
              <ul className="qlist">
                {provinces.slice(0, more ? 60 : 8).map((p) => (
                  <li key={p.province}>
                    <button className={`qrow fl-row ${sel?.kind === "province" && sel.p.province === p.province ? "on" : ""}`} onClick={() => pickProvince(p)}>
                      <b className="tabular fl-mm" style={{ color: RAIN_TINT[rainClass(p.mm)] }}>{p.mm}<small> mm</small></b>
                      <span>{p.province}<small className="faint"> · {p.heavy.length ? `${p.heavy.length} ${p.heavy.length === 1 ? "town" : "towns"}${p.prone.length ? `, ${p.prone.length} flood-prone` : ""}` : `${p.towns.length} at 30 to 50 mm`}</small></span>
                      <span className="mono faint">{whenRain(p, true)}</span>
                    </button>
                  </li>
                ))}
              </ul>
              {provinces.length > 8 && !more && <button className="btn more-list" onClick={() => setMore(true)}>Show all {provinces.length} provinces</button>}
            </>
          ) : <p className="fl-note">No town has had or expects 30 mm or more in a day. Official rainfall warnings: <a href="https://www.pagasa.dost.gov.ph" target="_blank" rel="noreferrer">PAGASA ↗</a></p>)
            : <p className="fl-note">The rain watch is unavailable right now.</p>)}

          {list === "towns" && (
            <>
              <p className="fl-note">Share of each town's land flooded to medium depth or worse in {L.long}. Tap any town on the map for its figures.</p>
              <ul className="qlist">
                {ranked.slice(0, more ? 40 : 8).map((m) => (
                  <li key={m.id}>
                    <button className={`qrow fl-row ${sel?.kind === "town" && sel.muni.id === m.id ? "on" : ""}`} onClick={() => pickTown(m)}>
                      <b className="tabular fl-mm">{pct(m[layer]![1])}</b>
                      <span>{m.name}<small className="faint"> · {provinceOf(m)}</small></span>
                      <span className="fl-bar" aria-hidden><i style={{ width: `${m[layer]![1] * 100}%` }} /></span>
                    </button>
                  </li>
                ))}
              </ul>
              {!more && <button className="btn more-list" onClick={() => setMore(true)}>Show the top 40</button>}
            </>
          )}

          {list === "floods" && (
            <>
              <p className="fl-note">The largest floods by people displaced, from the Dartmouth Flood Observatory archive. It ends in 2021.</p>
              <ul className="qlist">
                {worst.slice(0, more ? 40 : 8).map((e) => (
                  <li key={e.id}>
                    <button className={`qrow fl-row ${sel?.kind === "flood" && sel.event.id === e.id ? "on" : ""}`} onClick={() => pickFlood(e)}>
                      <b className="tabular fl-mm">{e.began.slice(0, 4)}</b>
                      <span>{causeLabel(e)}<small className="faint"> · {monthYear(e.began).split(" ")[0]}{eventDays(e) ? `, ${eventDays(e)} days` : ""}</small></span>
                      <span className="mono faint">{e.displaced != null ? (e.displaced >= 1e6 ? `${(e.displaced / 1e6).toFixed(1)}M` : `${Math.round(e.displaced / 1000)}k`) : ""}</span>
                    </button>
                  </li>
                ))}
              </ul>
              {!more && <button className="btn more-list" onClick={() => setMore(true)}>Show the top 40</button>}
            </>
          )}
        </aside>

        {sel && (
          <div className="fl-card replay glass">
            <button className="btn fl-close" onClick={close} aria-label="Close">×</button>
            {sel.kind === "town" && <TownCard m={sel.muni} watch={watch} row={townWatch.get(sel.muni.id)} />}
            {sel.kind === "flood" && <FloodCard e={sel.event} />}
            {sel.kind === "province" && watch && <ProvinceCard p={sel.p} onTown={pickTown} />}
          </div>
        )}
      </section>

      <section className="page-section">
        <div className="section-head">
          <div>
            <div className="eyebrow">History</div>
            <h2>Major floods, year by year</h2>
            <p>
              {events.length} floods large enough to enter the Dartmouth Flood Observatory archive between 1985 and 2021, with{" "}
              {events.reduce((s, e) => s + (e.dead ?? 0), 0).toLocaleString()} deaths and{" "}
              {people(events.reduce((s, e) => s + (e.displaced ?? 0), 0))} people displaced in all. The archive stopped updating in 2021.
            </p>
          </div>
        </div>
        <div className="card ts-card"><YearBars events={events} /></div>
        <div className="card" style={{ padding: 6, overflowX: "auto", marginTop: 16 }}>
          <table className="data-table">
            <thead><tr><th>Flood</th><th>Dates</th><th>Lasted</th><th>Deaths</th><th>Displaced</th></tr></thead>
            <tbody>
              {worst.slice(0, 12).map((e) => (
                <tr key={e.id} className="row-link" onClick={() => pickFlood(e)}>
                  <td>{causeLabel(e)}</td><td className="mono">{eventSpan(e)}</td><td className="tabular">{eventDays(e) ? `${eventDays(e)} days` : "n/a"}</td>
                  <td className="tabular">{e.dead?.toLocaleString() ?? "n/a"}</td><td className="tabular">{e.displaced?.toLocaleString() ?? "n/a"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {munis && (
        <section className="page-section">
          <div className="section-head">
            <div>
              <div className="eyebrow">Exposure</div>
              <h2>The most flood-prone provinces</h2>
              <p>Share of each province's mapped land flooded to medium depth or worse in a 100-year rain, from the UP NOAH hazard maps.</p>
            </div>
          </div>
          <ProvinceTable munis={munis} />
        </section>
      )}

      <section className="page-section">
        <div className="section-head"><div><div className="eyebrow">Reading this page</div><h2>What the maps and the forecast can tell you</h2></div></div>
        <div className="method-grid">
          <div>
            <h3>Hazard maps show where water can reach</h3>
            <p>
              The UP NOAH maps simulate floods from rain of a given rarity over detailed terrain. They show which land is in harm's way,
              not when it will flood. Some provinces are not mapped and stay blank; blank does not mean safe.
            </p>
          </div>
          <div>
            <h3>The rain watch tracks rain, not floods</h3>
            <p>
              For each town it takes the wettest day from yesterday through the day after tomorrow, because floods follow rain that
              has already fallen as well as rain to come. Amounts come from a weather model and are graded 30 mm moderate, 50 mm heavy,
              100 mm intense, 200 mm torrential. The model smooths local downpours, so real totals can be far higher, and whether rain
              becomes a flood depends on the ground, rivers and drains. <Link to="/methodology#floods">How it was checked →</Link>
            </p>
          </div>
        </div>
        <p className="faint" style={{ fontSize: 12, marginTop: 24 }}>
          Sources: UP NOAH / DOST hazard maps (ODbL); Dartmouth Flood Observatory; Open-Meteo forecast (CC BY 4.0); GDACS.
          Independent project. For official flood advisories and rainfall warnings, follow <a href="https://www.pagasa.dost.gov.ph" target="_blank" rel="noreferrer">PAGASA ↗</a>.
        </p>
      </section>
    </div>
  );
}

function Share({ label, tri }: { label: string; tri: [number, number, number] | null }) {
  return (
    <div className="fl-share">
      <span>{label}</span>
      {tri ? <><span className="fl-bar" aria-hidden><i style={{ width: `${tri[1] * 100}%` }} /></span><b className="tabular">{pct(tri[1])}</b></> : <span className="faint">not mapped</span>}
    </div>
  );
}

function TownCard({ m, watch, row }: { m: Muni; watch: FloodWatch | null; row?: FloodWatch["towns"][number] }) {
  const level = muniFloodLevel(m), km2 = floodKm2(m);
  const t = watch && row ? watchTown(watch, row, m) : null;
  const last = watch ? weekday(watch.days[watch.days.length - 1]) : "";
  return (
    <>
      <div className="eyebrow">{provinceOf(m) || "Town"} · {Math.round(m.areaKm2).toLocaleString()} km²</div>
      <div className="replay-name">{m.name}</div>
      <div className="fl-rating"><i style={{ background: EMBER[level] }} />Flood rating: <b>{LEVELS[level]}</b>
        {km2 >= 1 && <span className="faint"> · {Math.round(km2).toLocaleString()} km² of flood-prone land</span>}</div>
      <div className="fl-shares" data-tip="Share of the town's land flooded to medium depth or worse (UP NOAH).">
        <Share label="100-year rain" tri={m.flood100} />
        <Share label="5-year rain" tri={m.flood5} />
        <Share label="Storm surge" tri={m.surge4} />
      </div>
      {watch && (
        <p className="fl-forecast">
          {t && t.mm >= watch.watchMm
            ? <><b style={{ color: RAIN_TINT[rainClass(t.mm)] }}>{t.mm} mm {whenRain(t)}</b> ({RAIN_CLASS[rainClass(t.mm)].toLowerCase()} rain).
              {t.fell ? ` ${t.forecast} mm more forecast through ${last}.` : ` ${t.forecast} mm in all through ${last}; ${t.past} mm fell in the 3 days before.`}</>
            : <>No heavy rain: the wettest day from yesterday through {last} is {t ? `${t.mm} mm` : "under 15 mm"}.</>}
        </p>
      )}
      <Link className="dz-link" to={`/place?muni=${m.id}`}>Full hazard dossier →</Link>
    </>
  );
}

function FloodCard({ e }: { e: FloodEvent }) {
  return (
    <>
      <div className="eyebrow">Flood · {eventSpan(e)}</div>
      <div className="replay-name">{causeLabel(e)}</div>
      <dl className="fl-facts">
        <div><dt>Deaths</dt><dd className="tabular">{e.dead?.toLocaleString() ?? "n/a"}</dd></div>
        <div><dt>Displaced</dt><dd className="tabular">{people(e.displaced)}</dd></div>
        <div><dt>Lasted</dt><dd className="tabular">{eventDays(e) ? `${eventDays(e)} days` : "n/a"}</dd></div>
      </dl>
      <p className="faint" style={{ fontSize: 11, margin: "8px 0 0" }}>Outline: the affected region as drawn by the Dartmouth Flood Observatory, not the water's edge.</p>
    </>
  );
}

function ProvinceCard({ p, onTown }: { p: WatchProvince; onTown: (m: Muni) => void }) {
  // the towns with the most flood-prone land come first: that is where the rain matters most
  const pool = p.heavy.length ? p.heavy : p.towns;
  const show = [...pool].sort((a, b) => b.floodKm2 - a.floodKm2).slice(0, 5);
  const moderate = p.towns.length - p.heavy.length;
  return (
    <>
      <div className="eyebrow">Rain watch · {whenRain(p)}</div>
      <div className="replay-name">{p.province}</div>
      <p className="fl-forecast">
        <b style={{ color: RAIN_TINT[rainClass(p.mm)] }}>Up to {p.mm} mm in a day</b> ({RAIN_CLASS[rainClass(p.mm)].toLowerCase()} rain).
        {p.heavy.length ? ` ${p.heavy.length} ${p.heavy.length === 1 ? "town" : "towns"} at 50 mm or more${p.prone.length ? `, ${p.prone.length} rated flood-prone` : ""}${moderate ? `; ${moderate} more at 30 to 50 mm` : ""}.`
          : ` ${p.towns.length} ${p.towns.length === 1 ? "town" : "towns"} at 30 to 50 mm.`}
        {" "}Most flood-prone land:
      </p>
      <ul className="fl-towns">
        {show.map((t) => (
          <li key={t.muni.id}><button onClick={() => onTown(t.muni)}><i style={{ background: EMBER[t.floodLevel] }} />
            <span>{t.muni.name}<small className="faint"> · {Math.round(t.floodKm2).toLocaleString()} km²</small></span>
            <span className="mono faint">{t.mm} mm</span></button></li>
        ))}
      </ul>
    </>
  );
}

function YearBars({ events }: { events: FloodEvent[] }) {
  const [ref, { width }] = useSize<HTMLDivElement>();
  const years = useMemo(() => {
    const by = new Map<number, { n: number; dead: number; displaced: number }>();
    for (const e of events) {
      const y = Number(e.began.slice(0, 4));
      const o = by.get(y) ?? { n: 0, dead: 0, displaced: 0 };
      o.n++; o.dead += e.dead ?? 0; o.displaced += e.displaced ?? 0;
      by.set(y, o);
    }
    const out: { y: number; n: number; dead: number; displaced: number }[] = [];
    for (let y = 1985; y <= 2021; y++) out.push({ y, ...(by.get(y) ?? { n: 0, dead: 0, displaced: 0 }) });
    return out;
  }, [events]);
  const H = 150, max = Math.max(1, ...years.map((d) => d.n)), w = Math.max(width - 36, 100), bw = w / years.length;
  return (
    <div ref={ref}>
      <div className="eyebrow">Floods per year</div>
      {width > 0 && (
        <svg width={w} height={H + 22} style={{ display: "block", marginTop: 10, overflow: "visible" }}>
          {years.map((d, i) => (
            <g key={d.y} transform={`translate(${i * bw},0)`}>
              <rect x={1} width={Math.max(bw - 2, 1)} y={0} height={H} fill="transparent" tabIndex={0}
                data-tip-head={`${d.y} · ${d.n} ${d.n === 1 ? "flood" : "floods"}`} data-tip={d.n ? `${d.dead.toLocaleString()} deaths, ${people(d.displaced)} displaced.` : "None recorded."} />
              <rect x={1} width={Math.max(bw - 2, 1)} y={H - (d.n / max) * H} height={(d.n / max) * H} rx={2} fill="var(--series-2)" pointerEvents="none" />
              {(d.y % 5 === 0 || bw > 40) && <text x={bw / 2} y={H + 16} textAnchor="middle" className="axis-text">{d.y}</text>}
            </g>
          ))}
        </svg>
      )}
    </div>
  );
}

function ProvinceTable({ munis }: { munis: Map<number, Muni> }) {
  const rows = useMemo(() => {
    const by = new Map<string, { area: number; wet: number; towns: number; quarter: number }>();
    for (const m of munis.values()) {
      if (!m.flood100) continue;
      const k = provinceOf(m) || m.name;
      const o = by.get(k) ?? { area: 0, wet: 0, towns: 0, quarter: 0 };
      o.area += m.areaKm2; o.wet += m.areaKm2 * m.flood100[1]; o.towns++; if (m.flood100[1] >= 0.25) o.quarter++;
      by.set(k, o);
    }
    return [...by].map(([province, o]) => ({ province, ...o, share: o.wet / o.area })).filter((r) => r.area >= 300).sort((a, b) => b.share - a.share).slice(0, 12);
  }, [munis]);
  return (
    <div className="card" style={{ padding: 6, overflowX: "auto" }}>
      <table className="data-table">
        <thead><tr><th>Province</th><th>Flood-prone land</th><th>Area</th><th>Towns a quarter flood-prone</th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.province}><td>{r.province}</td><td className="tabular">{pct(r.share)}</td><td className="tabular">{Math.round(r.wet).toLocaleString()} km²</td>
              <td className="tabular">{r.quarter} of {r.towns}</td></tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
