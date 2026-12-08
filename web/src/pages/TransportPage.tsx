import { useFrame, useThree } from "@react-three/fiber";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import * as THREE from "three";
import { Hud } from "../components/Hud";
import { ShareButton } from "../components/ShareButton";
import { provinceOf } from "../lib/air";
import { EMBER, NEUTRAL } from "../lib/data";
import { IS_PHONE } from "../lib/device";
import { fmtDate } from "../lib/format";
import type { Muni } from "../lib/hazards";
import { LEVELS, loadMunis } from "../lib/hazards";
import { t, tx } from "../lib/i18n";
import PAGES from "../lib/pages.json";
import { kmBetween } from "../lib/shaking";
import { viewUrl, type Shareable } from "../lib/share";
import type { Line, Network, Station } from "../lib/transport";
import { KIND_NAME, METRO_MANILA, lineColor, loadNetwork, stationFloodProne, stationFloodsOften } from "../lib/transport";
import { MapStage, useMap, type MapApi } from "../three/MapStage";
import { LabelProjector, labelRef, useLabelRefs, type LabelAnchor, type LabelRefs } from "../three/ScreenLabels";
import { NetworkLines, StationDots, type StationColor } from "../three/TransportLayer";

const R = 6378137;
type Selection = { kind: "station"; s: Station } | { kind: "line"; li: number } | null;
type ListKey = "lines" | "flood";
const levelColor = (l: number | null) => (l == null ? "#3c434a" : l <= 0 ? NEUTRAL : EMBER[Math.min(4, l)]);

/* A click or tap on the map (not a drag) reports the point, and how many km a screen pixel covers there. */
function MapPick({ onPick }: { onPick: (lat: number, lon: number, kmPerPx: number) => void }) {
  const { terrain, frame } = useMap();
  const { gl, camera } = useThree();
  useEffect(() => {
    const el = gl.domElement;
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), ray = new THREE.Raycaster();
    let down: { x: number; y: number } | null = null;
    const at = (cx: number, cy: number) => {
      const r = el.getBoundingClientRect();
      ray.setFromCamera(new THREE.Vector2(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1), camera);
      const v = new THREE.Vector3();
      if (!ray.ray.intersectPlane(plane, v)) return null;
      const u = v.x / frame.sizeX + 0.5, w = v.z / frame.sizeZ + 0.5;
      const mx = terrain.merc.x0 + u * (terrain.merc.x1 - terrain.merc.x0), my = terrain.merc.y1 - w * (terrain.merc.y1 - terrain.merc.y0);
      return { lat: (Math.atan(Math.sinh(my / R)) * 180) / Math.PI, lon: (mx / R) * (180 / Math.PI), inside: u >= 0 && u <= 1 && w >= 0 && w <= 1 };
    };
    const onDown = (e: PointerEvent) => { down = { x: e.clientX, y: e.clientY }; };
    const onUp = (e: PointerEvent) => {
      if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) { down = null; return; }
      down = null;
      const p = at(e.clientX, e.clientY), q = at(e.clientX + 10, e.clientY);
      if (!p || !p.inside) return;
      onPick(p.lat, p.lon, q ? kmBetween(p.lat, p.lon, q.lat, q.lon) / 10 : 0.5);
    };
    el.addEventListener("pointerdown", onDown);
    el.addEventListener("pointerup", onUp);
    return () => { el.removeEventListener("pointerdown", onDown); el.removeEventListener("pointerup", onUp); };
  }, [gl, camera, terrain, frame, onPick]);
  return null;
}

function Anchors({ items, refs }: { items: { id: string; lat: number; lon: number }[]; refs: LabelRefs }) {
  const { project } = useMap();
  const anchors = useMemo<LabelAnchor[]>(() => items.map((p, i) => {
    const q = project(p.lon, p.lat);
    return { id: p.id, pos: [q.x, 0.015, q.z], box: "above", yields: i > 0 }; // just above the ground: a tall anchor drifts off its point when zoomed in
  }), [items, project]);
  return <LabelProjector anchors={anchors} refs={refs} />;
}

function Spin() { useFrame(() => null); return null; }

/** distance from a point to the nearest part of a line, km */
function kmToLine(l: Line, lat: number, lon: number): number {
  let best = Infinity;
  const k = Math.cos((lat * Math.PI) / 180) * 111.32;
  for (const p of l.paths) for (let i = 0; i < p.length - 1; i++) {
    const ax = (p[i][1] - lon) * k, ay = (p[i][0] - lat) * 110.57, bx = (p[i + 1][1] - lon) * k, by = (p[i + 1][0] - lat) * 110.57;
    const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
    const f = L > 0 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L)) : 0;
    best = Math.min(best, Math.hypot(ax + f * dx, ay + f * dy));
  }
  return best;
}

export function TransportPage() {
  const [net, setNet] = useState<Network | null>(null);
  const [failed, setFailed] = useState(false);
  const [munis, setMunis] = useState<Map<number, Muni> | null>(null);
  const [colorBy, setColorBy] = useState<StationColor>("line");
  const [showBus, setShowBus] = useState(true);
  const [showBuilding, setShowBuilding] = useState(true);
  const [list, setList] = useState<ListKey>("lines");
  const [sel, setSel] = useState<Selection>(null);
  const [more, setMore] = useState(false);
  const [ready, setReady] = useState(false);
  const [params] = useSearchParams();
  const map = useRef<MapApi>(null);
  const canvasBox = useRef<HTMLDivElement>(null);
  const refs = useLabelRefs();

  useEffect(() => {
    document.title = t(PAGES.transport.title);
    window.scrollTo(0, 0);
    loadNetwork().then(setNet).catch(() => setFailed(true));
    loadMunis().then(setMunis);
  }, []);

  const lines = useMemo(() => net?.lines ?? [], [net]);
  const stations = useMemo(() => net?.stations ?? [], [net]);
  const visibleLine = useCallback((l: Line) => (l.kind !== "busway" || showBus) && (l.status !== "construction" || showBuilding), [showBus, showBuilding]);
  const shownLines = useMemo(() => lines.map((l) => (visibleLine(l) ? l : { ...l, paths: [] })), [lines, visibleLine]);
  const shownStations = useMemo(() => stations.filter((s) => s.lines.some((li) => visibleLine(lines[li]))), [stations, lines, visibleLine]);
  const rail = stations.filter((s) => s.kind === "rail");
  const often = rail.filter(stationFloodsOften), prone = rail.filter(stationFloodProne);
  const openLines = lines.filter((l) => l.status === "open");
  const lineList = useMemo(() => [...lines].map((l, li) => ({ l, li })).sort((a, b) =>
    Number(a.l.status !== "open") - Number(b.l.status !== "open") || Number(a.l.kind === "busway") - Number(b.l.kind === "busway") || a.l.name.localeCompare(b.l.name)), [lines]);
  const floodList = useMemo(() => stations.filter(stationFloodProne).sort((a, b) => (b.flood5 ?? 0) - (a.flood5 ?? 0) || (b.flood ?? 0) - (a.flood ?? 0) || a.name.localeCompare(b.name)), [stations]);
  const lineNames = (s: Station) => s.lines.map((li) => lines[li]?.name).filter(Boolean).join(", ");
  const townOf = (s: Station) => { const m = munis?.get(s.muni); return m ? `${m.name}, ${provinceOf(m)}` : ""; };

  const freeArea = () => {
    const box = canvasBox.current?.getBoundingClientRect();
    const panel = document.querySelector(".fl-panel")?.getBoundingClientRect();
    if (!box || window.innerWidth <= 720) return { left: 18, right: 18, top: 70, bottom: 30 };
    return { left: panel ? panel.right - box.left + 32 : 40, right: 48, top: 110, bottom: 160 };
  };
  const fitBox = (b: { south: number; north: number; west: number; east: number }, tiltDeg = 34) =>
    map.current?.fitPoints([{ lat: b.south, lon: b.west }, { lat: b.north, lon: b.east }, { lat: b.south, lon: b.east }, { lat: b.north, lon: b.west }],
      { tiltDeg, azimuthDeg: 8, seconds: 1.6, padding: freeArea() });
  const home = () => fitBox(METRO_MANILA, 30);
  const toTop = () => { if (window.scrollY > 40) window.scrollTo({ top: 0, behavior: "smooth" }); };

  const pickStation = useCallback((s: Station) => {
    setSel({ kind: "station", s });
    toTop();
    const d = 0.03;
    fitBox({ south: s.lat - d, north: s.lat + d, west: s.lon - d, east: s.lon + d }, 42);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const pickLine = useCallback((li: number) => {
    if (!net) return;
    setSel({ kind: "line", li });
    toTop();
    const pts = net.lines[li].paths.flat();
    if (!pts.length) return;
    const lat = pts.map((p) => p[0]), lon = pts.map((p) => p[1]);
    const pad = 0.02;
    fitBox({ south: Math.min(...lat) - pad, north: Math.max(...lat) + pad, west: Math.min(...lon) - pad, east: Math.max(...lon) + pad }, 32);
  }, [net]); // eslint-disable-line react-hooks/exhaustive-deps
  const close = () => { setSel(null); home(); };
  const onMapPick = useCallback((lat: number, lon: number, kmPerPx: number) => {
    let best: Station | null = null, bd = Infinity;
    for (const s of shownStations) { const d = kmBetween(lat, lon, s.lat, s.lon); if (d < bd) { bd = d; best = s; } }
    if (best && bd <= Math.max(0.12, kmPerPx * 10)) { pickStation(best); return; }
    let bl = -1, bk = Infinity;
    shownLines.forEach((l, li) => { if (!l.paths.length) return; const d = kmToLine(l, lat, lon); if (d < bk) { bk = d; bl = li; } });
    if (bl >= 0 && bk <= Math.max(0.1, kmPerPx * 8)) pickLine(bl);
  }, [shownStations, shownLines, pickStation, pickLine]);

  // first view: Metro Manila; deep links: /transport?station=<name>, ?line=<id>
  const linked = useRef(false);
  useEffect(() => {
    if (linked.current || !ready || !net) return;
    linked.current = true;
    const sn = params.get("station"), lid = params.get("line");
    const s = sn ? net.stations.find((x) => x.name === sn) : null;
    const li = lid ? net.lines.findIndex((x) => x.id === lid) : -1;
    if (s) pickStation(s);
    else if (li >= 0) pickLine(li);
    else home();
  }, [ready, net, params]); // eslint-disable-line react-hooks/exhaustive-deps

  const shareSelection = (): Shareable => {
    const title = document.title;
    if (sel?.kind === "station") return { title, url: viewUrl("/transport", { station: sel.s.name }),
      text: stationFloodsOften(sel.s) ? t("{name} station ({lines}): the land around it floods even in a 5-year rain.", { name: sel.s.name, lines: lineNames(sel.s) })
        : t("{name} station ({lines}) and the flood hazard around it.", { name: sel.s.name, lines: lineNames(sel.s) }) };
    if (sel?.kind === "line") return { title, url: viewUrl("/transport", { line: lines[sel.li].id }), text: t("{line}: its stations and which of them sit in flood-prone land.", { line: lines[sel.li].name }) };
    return { title, url: viewUrl("/transport"), text: t("Metro Manila's rail lines and busway, and which stations sit in flood-prone land.") };
  };

  const labels: { id: string; name: string; lat: number; lon: number; color: string }[] = sel?.kind === "station" ? [{ id: "s", name: sel.s.name, lat: sel.s.lat, lon: sel.s.lon, color: lineColor(lines[sel.s.lines[0]]) }]
    : sel?.kind === "line" ? (lines[sel.li].stationIds.length ? [0, lines[sel.li].stationIds.length - 1].map((k) => stations[lines[sel.li].stationIds[k]]).map((s, i) => ({ id: `e${i}`, name: s.name, lat: s.lat, lon: s.lon, color: lineColor(lines[sel.li]) })) : [])
      : openLines.filter((l) => l.kind !== "busway" && l.stationIds.length && visibleLine(l)).slice(0, IS_PHONE ? 2 : 5).map((l) => {
        const s = stations[l.stationIds[Math.floor(l.stationIds.length / 2)]];
        return { id: `l-${l.id}`, name: l.name, lat: s.lat, lon: s.lon, color: lineColor(l) };
      });

  return (
    <div className="vpage floods transport">
      <section className="vhero">
        <div className="vhero-canvas" ref={canvasBox}>
          <MapStage ref={map} fixed={false} onReady={() => setReady(true)}>
            <Spin />
            {net && <NetworkLines lines={shownLines} selected={sel?.kind === "line" ? sel.li : null} dim={colorBy === "flood"} />}
            {net && <StationDots stations={shownStations} lines={lines} colorBy={colorBy} selected={sel?.kind === "station" ? sel.s : null} />}
            <MapPick onPick={onMapPick} />
            <Anchors refs={refs} items={labels} />
          </MapStage>
          <div className="labels-layer local">
            {labels.map((x) => (
              <div key={x.id} ref={labelRef(refs, x.id)} className="label-anchor">
                <span className="map-label rain-label"><i className="tr-swatch" style={{ background: x.color }} /><span>{x.name}</span></span>
              </div>
            ))}
          </div>
        </div>
        <div className="vhero-shade" />
        <Hud label={`TRANSPORT · ${net ? `${openLines.length} LINES · ${rail.length} RAIL STATIONS` : "LOADING"} · OPENSTREETMAP`} />

        <aside className="fl-panel ty-panel glass fade-in">
          <div className="eyebrow">{t("Transport · rail, busway and floods")}</div>
          <h1 className="ty-title">{t("Transport")}</h1>
          <div className="hz-stats" style={{ marginTop: 4 }}>
            <div><b className="tabular">{net ? rail.length : "…"}</b><span>{t("rail stations")}</span></div>
            <div><b className="tabular">{net ? prone.length : "…"}</b><span>{t("in high flood hazard")}</span></div>
          </div>
          {net && (
            <button className="hz-alert" onClick={() => { setList("flood"); setMore(false); }}>
              <span className="mono">{t("Flood risk · rail stations")}</span>
              <b>{t("{n} of {total} rail stations sit where even a 5-year rain floods much of the land around them.", { n: often.length, total: rail.length })}</b>
              <span className="faint">{t("Elevated lines run above the water, but people still have to reach the stairs.")}</span>
            </button>
          )}
          {failed && (
            <div className="hz-alert calm" style={{ cursor: "default" }}>
              <span className="mono">{t("Transport data unavailable")}</span>
              <span>{t("The rail network could not be loaded.")}</span>
            </div>
          )}
          <div className="toggles fl-toggles">
            <label><input type="checkbox" checked={showBus} onChange={(e) => setShowBus(e.target.checked)} /> {t("EDSA Carousel busway")}</label>
            <label><input type="checkbox" checked={showBuilding} onChange={(e) => setShowBuilding(e.target.checked)} /> {t("Lines under construction")}<span className="tr-dash" aria-hidden /></label>
          </div>
          <div className="eyebrow" style={{ marginTop: 12 }}>{t("Station colour")}</div>
          <div className="seg" style={{ marginTop: 6 }}>
            <button className={colorBy === "line" ? "on" : ""} onClick={() => setColorBy("line")}>{t("By line")}</button>
            <button className={colorBy === "flood" ? "on" : ""} onClick={() => setColorBy("flood")}>{t("By flood hazard")}</button>
          </div>
          {colorBy === "flood" && (
            <div className="fl-legend-row faint">
              {[0, 1, 2, 3, 4].map((l) => <span key={l}><i style={{ background: levelColor(l) }} />{LEVELS[l]}</span>)}
            </div>
          )}

          <div className="seg fl-tabs" role="tablist">
            {([["lines", t("Lines")], ["flood", t("Flood-prone stations")]] as [ListKey, string][]).map(([k, label]) => (
              <button key={k} role="tab" aria-selected={list === k} className={list === k ? "on" : ""} onClick={() => { setList(k); setMore(false); }}>{label}</button>
            ))}
          </div>
          {list === "lines" && net && (
            <>
            <p className="fl-note">{t("Each line, with how many of its stations are in high flood hazard.")}</p>
            <ul className="qlist">
              {lineList.map(({ l, li }) => {
                const st = l.stationIds.map((i) => stations[i]);
                const wet = st.filter(stationFloodProne).length;
                return (
                  <li key={l.id}>
                    <button className={`qrow fl-row hl-row ${sel?.kind === "line" && sel.li === li ? "on" : ""}`} onClick={() => pickLine(li)}>
                      <b className="fl-mm"><i className="tr-swatch wide" style={{ background: lineColor(l), opacity: l.status === "open" ? 1 : 0.6 }} /></b>
                      <span>{l.name}<small className="faint"> · {KIND_NAME[l.kind]}</small></span>
                      <span className="mono faint">{l.status === "open" ? (st.length ? `${wet}/${st.length}` : "") : t("building")}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
            </>
          )}
          {list === "flood" && net && (
            <>
              <p className="fl-note">{t("Stations where the land within 1 km is in high or very high flood hazard in a 100-year rain, those that flood even in a 5-year rain first.")}</p>
              <ul className="qlist">
                {floodList.slice(0, more ? 80 : 10).map((s) => (
                  <li key={s.id}>
                    <button className={`qrow fl-row hl-row ${sel?.kind === "station" && sel.s.id === s.id ? "on" : ""}`} onClick={() => pickStation(s)}>
                      <b className="fl-mm"><i className="tr-swatch" style={{ background: lineColor(lines[s.lines[0]]) }} /></b>
                      <span>{s.name}<small className="faint"> · {lineNames(s)}</small></span>
                      <span className="mono" style={{ color: levelColor(stationFloodsOften(s) ? s.flood5 : s.flood) }}>{stationFloodsOften(s) ? t("5-year rain") : LEVELS[s.flood ?? 0]}</span>
                    </button>
                  </li>
                ))}
              </ul>
              {floodList.length > 10 && !more && <button className="btn more-list" onClick={() => setMore(true)}>{t("Show all {n}", { n: floodList.length })}</button>}
            </>
          )}
        </aside>

        {sel && net && (
          <div className="fl-card replay glass">
            <ShareButton kind="transport" compact up className="fl-card-share" get={shareSelection} />
            <button className="btn fl-close" onClick={close} aria-label={t("Close")}>×</button>
            {sel.kind === "station" && <StationCard s={sel.s} net={net} town={townOf(sel.s)} onLine={pickLine} />}
            {sel.kind === "line" && <LineCard li={sel.li} net={net} onStation={pickStation} />}
          </div>
        )}
      </section>

      <section className="page-section">
        <div className="section-head"><div><div className="eyebrow">{t("Reading this page")}</div><h2>{t("What the map shows, and what is coming")}</h2></div></div>
        <div className="method-grid">
          <div>
            <h3>{t("The network comes from OpenStreetMap")}</h3>
            <p>{t("Lines, stations and the busway are as volunteers have mapped them on OpenStreetMap, extracted {date}. Lines it marks as under construction are dashed: they are not running yet.", { date: net ? fmtDate(net.extractedAt.slice(0, 10)) : "n/a" })}</p>
          </div>
          <div>
            <h3>{t("What the flood ratings mean")}</h3>
            <p>{t("Each station is rated on the land within 1 km of it, on the same scale as a point in the area lookup, from UP NOAH's flood and storm surge maps. Most of Metro Manila's rail runs on viaducts above the water; the rating says whether the streets around a station flood, which is what decides whether people can reach it.")}</p>
          </div>
          <div>
            <h3>{t("Not here yet")}</h3>
            <p>{t("Live traffic on the main roads and trains drawn at their timetable positions are planned. No public feed gives live train or bus positions in the Philippines, so this page will not pretend to show them.")}</p>
          </div>
        </div>
        <p className="faint" style={{ fontSize: 12, marginTop: 24 }}>
          {tx("Sources: rail and busway network © <osm>OpenStreetMap ↗</osm> contributors (ODbL); UP NOAH hazard maps. Independent project. For service status, follow the operators: LRTA, MRT-3, PNR and the EDSA Busway.", {}, {
            osm: (c) => <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">{c}</a>,
          })}
        </p>
      </section>
    </div>
  );
}

function StationCard({ s, net, town, onLine }: { s: Station; net: Network; town: string; onLine: (li: number) => void }) {
  return (
    <>
      <div className="eyebrow">{town}</div>
      <div className="replay-name">{s.name}</div>
      <ul className="fl-towns">
        {s.lines.map((li) => (
          <li key={li}><button onClick={() => onLine(li)}><i style={{ background: lineColor(net.lines[li]) }} /><span>{net.lines[li].name}<small className="faint"> · {KIND_NAME[net.lines[li].kind]}</small></span><span /></button></li>
        ))}
      </ul>
      <div className="lvl">
        <div className="lvl-top"><span>{t("Flooding, 100-year rain")}</span><b style={{ color: (s.flood ?? 0) >= 3 ? "var(--ember-5)" : "var(--ink-1)" }}>{s.flood == null ? t("not mapped") : LEVELS[s.flood]}</b></div>
        <div className="lvl-bar">{[0, 1, 2, 3, 4].map((i) => <i key={i} style={{ background: s.flood != null && i <= s.flood ? levelColor(s.flood) : "rgba(255,255,255,0.07)" }} />)}</div>
        <div className="lvl-why">{t("Within 1 km, on the area lookup's scale")}</div>
      </div>
      <div className="lvl">
        <div className="lvl-top"><span>{t("Flooding, 5-year rain")}</span><b style={{ color: (s.flood5 ?? 0) >= 3 ? "var(--ember-5)" : "var(--ink-1)" }}>{s.flood5 == null ? t("not mapped") : LEVELS[s.flood5]}</b></div>
        <div className="lvl-bar">{[0, 1, 2, 3, 4].map((i) => <i key={i} style={{ background: s.flood5 != null && i <= s.flood5 ? levelColor(s.flood5) : "rgba(255,255,255,0.07)" }} />)}</div>
      </div>
      {(s.surge ?? 0) > 0 && <p className="fl-forecast">{t("Storm surge around it: {level}.", { level: LEVELS[s.surge ?? 0] })}</p>}
      <Link className="dz-link" to={`/place?lat=${s.lat.toFixed(5)}&lon=${s.lon.toFixed(5)}&name=${encodeURIComponent(t("{name} station", { name: s.name }))}`}>{t("Full hazard report for this spot →")}</Link>
    </>
  );
}

function LineCard({ li, net, onStation }: { li: number; net: Network; onStation: (s: Station) => void }) {
  const l = net.lines[li];
  const st = l.stationIds.map((i) => net.stations[i]);
  const wet = st.filter(stationFloodProne).length, often = st.filter(stationFloodsOften).length;
  return (
    <>
      <div className="eyebrow">{KIND_NAME[l.kind]}{l.operator ? ` · ${l.operator}` : ""}</div>
      <div className="replay-name">{l.name}</div>
      {l.status === "construction" ? (
        <p className="fl-forecast">{t("Marked as under construction on OpenStreetMap. It is drawn dashed and has no stations here yet.")}</p>
      ) : st.length ? (
        <>
          <p className="fl-forecast">{t("{n} stations. {wet} sit in high flood hazard; {often} where even a 5-year rain floods the land around them.", { n: st.length, wet, often })}</p>
          <ol className="tr-strip">
            {st.map((s) => (
              <li key={s.id}><button onClick={() => onStation(s)}>
                <i style={{ background: levelColor(s.flood), borderColor: lineColor(l) }} /><span>{s.name}</span>
                {stationFloodsOften(s) && <small className="hl-flag">{t("floods even in a 5-year rain")}</small>}
              </button></li>
            ))}
          </ol>
        </>
      ) : <p className="fl-forecast">{t("No stations are mapped on this line.")}</p>}
    </>
  );
}
