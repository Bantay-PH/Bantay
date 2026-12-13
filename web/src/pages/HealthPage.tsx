import { useFrame, useThree } from "@react-three/fiber";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import * as THREE from "three";
import { Hud } from "../components/Hud";
import { ShareButton } from "../components/ShareButton";
import { provinceOf } from "../lib/air";
import type { VolcanoSummary } from "../lib/data";
import { EMBER, NEUTRAL, loadVolcanoes } from "../lib/data";
import { IS_PHONE } from "../lib/device";
import { fmtDate } from "../lib/format";
import type { Facility, HealthData, Kind } from "../lib/health";
import {
  KIND_COLOR, KIND_LABEL, KIND_PLURAL, admits, facilityType, floodProne, floodsOften, hazardFlags, loadHealth, nearest, nearestCare, osmUrl, ownLabel,
} from "../lib/health";
import type { Muni } from "../lib/hazards";
import { LEVELS, loadMuniShape, loadMunis, muniAt } from "../lib/hazards";
import { t, tx } from "../lib/i18n";
import PAGES from "../lib/pages.json";
import { kmBetween } from "../lib/shaking";
import { viewUrl, type Shareable } from "../lib/share";
import { GeoOutline } from "../three/GeoOutline";
import { FacilityDots, type ColorBy } from "../three/HealthLayer";
import { MapStage, useMap, type MapApi } from "../three/MapStage";
import { LabelProjector, labelRef, useLabelRefs, type LabelAnchor, type LabelRefs } from "../three/ScreenLabels";

const R = 6378137;
type Selection = { kind: "facility"; f: Facility } | { kind: "town"; muni: Muni } | null;
type ListKey = "flood" | "danger";
type Group = "admit" | "centres" | "other";
const GROUP_OF: Record<Kind, Group> = { hospital: "admit", infirmary: "admit", health_centre: "centres", bhs: "centres", birthing: "other", clinic: "other" };
const levelColor = (l: number | null) => (l == null ? "#3c434a" : l <= 0 ? NEUTRAL : EMBER[Math.min(4, l)]);
const km = (x: number) => (x < 10 ? x.toFixed(1) : Math.round(x).toString());

/* A click or tap on the map (not a drag) reports the point's latitude and longitude. */
function MapPick({ onPick }: { onPick: (lat: number, lon: number, kmPerPx: number) => void }) {
  const { terrain, frame } = useMap();
  const { gl, camera } = useThree();
  useEffect(() => {
    const el = gl.domElement;
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), hit = new THREE.Vector3(), hit2 = new THREE.Vector3(), ray = new THREE.Raycaster();
    let down: { x: number; y: number } | null = null;
    const toLatLon = (v: THREE.Vector3) => {
      const u = v.x / frame.sizeX + 0.5, w = v.z / frame.sizeZ + 0.5;
      const mx = terrain.merc.x0 + u * (terrain.merc.x1 - terrain.merc.x0), my = terrain.merc.y1 - w * (terrain.merc.y1 - terrain.merc.y0);
      return { lat: (Math.atan(Math.sinh(my / R)) * 180) / Math.PI, lon: (mx / R) * (180 / Math.PI), u, w };
    };
    const onDown = (e: PointerEvent) => { down = { x: e.clientX, y: e.clientY }; };
    const onUp = (e: PointerEvent) => {
      if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) { down = null; return; }
      down = null;
      const r = el.getBoundingClientRect();
      const at = (px: number) => {
        ray.setFromCamera(new THREE.Vector2(((px - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
        return ray.ray.intersectPlane(plane, px === e.clientX ? hit : hit2);
      };
      if (!at(e.clientX)) return;
      const p = toLatLon(hit);
      if (p.u < 0 || p.u > 1 || p.w < 0 || p.w > 1) return;
      // how many km one screen pixel covers here, so a tap can catch a facility a few pixels away
      const q = at(e.clientX + 10) ? toLatLon(hit2) : null;
      const kmPerPx = q ? kmBetween(p.lat, p.lon, q.lat, q.lon) / 10 : 0.5;
      onPick(p.lat, p.lon, kmPerPx);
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

function Spin() { useFrame(() => null); return null; }

const fold = (x: string) => x.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

export function HealthPage() {
  const [data, setData] = useState<HealthData | null>(null);
  const [failed, setFailed] = useState(false);
  const [munis, setMunis] = useState<Map<number, Muni> | null>(null);
  const [volcanoes, setVolcanoes] = useState<VolcanoSummary[]>([]);
  const [show, setShow] = useState<Record<Group, boolean>>({ admit: true, centres: true, other: false });
  const [colorBy, setColorBy] = useState<ColorBy>("type");
  const [list, setList] = useState<ListKey>("flood");
  const [sel, setSel] = useState<Selection>(null);
  const [q, setQ] = useState("");
  const [searching, setSearching] = useState(false);
  const searchBox = useRef<HTMLInputElement>(null);
  const [more, setMore] = useState(false);
  const [ready, setReady] = useState(false);
  const [params] = useSearchParams();
  const map = useRef<MapApi>(null);
  const canvasBox = useRef<HTMLDivElement>(null);
  const refs = useLabelRefs();

  useEffect(() => {
    document.title = t(PAGES.health.title);
    window.scrollTo(0, 0);
    loadHealth().then(setData).catch(() => setFailed(true));
    loadMunis().then(setMunis);
    loadVolcanoes().then(setVolcanoes).catch(() => null);
  }, []);

  const all = useMemo(() => data?.facilities ?? [], [data]);
  const shown = useMemo(() => all.filter((f) => show[GROUP_OF[f.kind]]), [all, show]);
  const hospitals = useMemo(() => all.filter(admits), [all]);
  const major = useMemo(() => all.filter((f) => f.kind === "hospital" && (f.level ?? 0) >= 2), [all]);
  const majorOften = useMemo(() => major.filter(floodsOften), [major]);
  const majorProne = useMemo(() => major.filter((f) => !f.approx && floodProne(f)), [major]);
  const mapped = (f: Facility) => !f.approx;
  // lists: the hospitals that admit patients, biggest and highest level first
  const rank = (a: Facility, b: Facility) => (b.level ?? 0) - (a.level ?? 0) || (b.beds ?? 0) - (a.beds ?? 0) || a.name.localeCompare(b.name);
  const floodList = useMemo(() => hospitals.filter((f) => mapped(f) && floodsOften(f)).sort(rank), [hospitals]);
  const dangerList = useMemo(() => hospitals.filter((f) => mapped(f) && (f.pdz || (f.faultKm != null && f.faultKm < 2) || (f.slide ?? 0) >= 3 || (f.surge ?? 0) >= 3))
    .sort((a, b) => Number(!!b.pdz) - Number(!!a.pdz) || rank(a, b)), [hospitals]);
  const town = (f: Facility) => munis?.get(f.muni);
  const where = (f: Facility) => { const m = town(f); return m ? `${m.name}, ${provinceOf(m)}` : ""; };
  const found = useMemo(() => {
    const s = fold(q.trim());
    if (s.length < 2 || !munis) return { facilities: [] as Facility[], towns: [] as Muni[] };
    const facilities = all.filter((f) => fold(f.name).includes(s)).sort((a, b) => Number(!admits(a)) - Number(!admits(b)) || rank(a, b)).slice(0, 12);
    const towns = [...munis.values()].filter((m) => fold(m.name).startsWith(s) || fold(m.name).includes(` ${s}`)).slice(0, 6);
    return { facilities, towns };
  }, [q, all, munis]);
  const pdzName = (slug: string | null) => volcanoes.find((v) => v.slug === slug)?.name ?? slug ?? "";

  const freeArea = () => {
    const box = canvasBox.current?.getBoundingClientRect();
    const panel = document.querySelector(".fl-panel")?.getBoundingClientRect();
    if (!box || window.innerWidth <= 720) return { left: 18, right: 18, top: 70, bottom: 30 };
    return { left: panel ? panel.right - box.left + 32 : 40, right: 48, top: 110, bottom: 250 };
  };
  const fit = (pts: { lat: number; lon: number }[], tiltDeg = 36) => map.current?.fitPoints(pts, { tiltDeg, azimuthDeg: 10, seconds: 1.6, padding: freeArea() });
  const toTop = () => { if (window.scrollY > 40) window.scrollTo({ top: 0, behavior: "smooth" }); };
  const around = (lat: number, lon: number, d: number) => [{ lat: lat - d, lon: lon - d }, { lat: lat + d, lon: lon + d }, { lat: lat - d, lon: lon + d }, { lat: lat + d, lon: lon - d }];

  const pickFacility = useCallback((f: Facility) => {
    setSel({ kind: "facility", f });
    toTop();
    fit(around(f.lat, f.lon, 0.045), 42);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const pickTown = useCallback((m: Muni) => {
    setSel({ kind: "town", muni: m });
    toTop();
    const [w, s, e, n] = m.bbox ?? [m.lon - 0.05, m.lat - 0.05, m.lon + 0.05, m.lat + 0.05];
    const padLat = Math.max(0.08, (n - s) * 0.5), padLon = Math.max(0.08, (e - w) * 0.5);
    fit([{ lat: s - padLat, lon: w - padLon }, { lat: n + padLat, lon: e + padLon }, { lat: s - padLat, lon: e + padLon }, { lat: n + padLat, lon: w - padLon }], 38);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const close = () => { setSel(null); map.current?.home(1.4); };
  const onMapPick = useCallback((lat: number, lon: number, kmPerPx: number) => {
    // a facility within a few pixels of the tap, else the town
    const hit = nearest(shown, lat, lon, () => true, 1)[0];
    if (hit && hit.km <= Math.max(0.15, kmPerPx * 9)) { pickFacility(hit.f); return; }
    muniAt(lat, lon).then((m) => { if (m) pickTown(m); });
  }, [shown, pickFacility, pickTown]);

  // deep links: /health?facility=<OpenStreetMap id or index>, ?town=<id>, ?show=flood|danger|find
  const linked = useRef(false);
  useEffect(() => {
    if (linked.current || !ready || !munis || !data) return;
    linked.current = true;
    const fid = params.get("facility"), townId = Number(params.get("town")), showList = params.get("show");
    if (showList === "flood" || showList === "danger") setList(showList);
    if (showList === "find") searchBox.current?.focus();
    if (fid) {
      const f = data.facilities.find((x) => x.osm === fid) ?? data.facilities[Number(fid)];
      if (f) pickFacility(f);
    } else if (townId && munis.get(townId)) pickTown(munis.get(townId)!);
  }, [ready, munis, data, params]); // eslint-disable-line react-hooks/exhaustive-deps

  const shareSelection = (): Shareable => {
    const title = document.title;
    if (sel?.kind === "facility") {
      const f = sel.f, flags = hazardFlags(f);
      return { title, url: viewUrl("/health", { facility: f.osm ?? String(f.i) }),
        text: flags.length ? t("{name}: {type}, {flags}.", { name: f.name, type: facilityType(f), flags: flags.join(", ") })
          : t("{name}: {type}, and the hazards around it.", { name: f.name, type: facilityType(f) }) };
    }
    if (sel?.kind === "town") return { title, url: viewUrl("/health", { town: sel.muni.id }), text: t("{town}: its hospitals and health centres, the nearest care, and the hazards they face.", { town: sel.muni.name }) };
    return { title, url: viewUrl("/health"), text: t("Every hospital and health centre in the Philippines on one map, and which of them sit in flood, landslide and volcano hazard zones.") };
  };

  // labels: the selected facility, a selected town's hospitals, or the largest hospitals that flood often
  const labels: Facility[] = sel?.kind === "facility" ? [sel.f]
    : sel?.kind === "town" ? hospitals.filter((f) => f.muni === sel.muni.id && mapped(f)).sort(rank).slice(0, IS_PHONE ? 3 : 5)
      : floodList.filter((f) => f.level === 3).slice(0, IS_PHONE ? 2 : 4);
  const updated = data ? fmtDate(data.generatedAt.slice(0, 10)) : "";

  return (
    <div className="vpage floods health">
      <section className="vhero">
        <div className="vhero-canvas" ref={canvasBox}>
          <MapStage ref={map} fixed={false} onReady={() => setReady(true)}>
            <Spin />
            {data && <FacilityDots items={shown} colorBy={colorBy} selected={sel?.kind === "facility" ? sel.f : null} />}
            <MapPick onPick={onMapPick} />
            {sel?.kind === "town" && <TownOutline id={sel.muni.id} />}
            <Anchors refs={refs} items={labels.map((f) => ({ id: `h${f.i}`, lat: f.lat, lon: f.lon }))} />
          </MapStage>
          <div className="labels-layer local">
            {labels.map((f) => (
              <div key={f.i} ref={labelRef(refs, `h${f.i}`)} className="label-anchor">
                <button className="map-label rain-label" onClick={() => pickFacility(f)}>
                  <span>{f.name}</span>
                  {f.level ? <b className="wide" style={{ background: KIND_COLOR.hospital, color: "#06222b" }}>L{f.level}</b> : null}
                </button>
              </div>
            ))}
          </div>
        </div>
        <div className="vhero-shade" />
        <Hud label={`HEALTH · ${data ? `${hospitals.length.toLocaleString()} HOSPITALS AND INFIRMARIES · ${all.length.toLocaleString()} FACILITIES` : "LOADING"}`} />

        {/* Find a facility or town: over the map, so it is the first thing to reach for */}
        <div className="h-search fade-in" role="search">
          <div className="search-wrap">
            <svg className="h-search-icon" viewBox="0 0 16 16" aria-hidden><circle cx="7" cy="7" r="4.6" /><path d="M10.4 10.4 14 14" /></svg>
            <input ref={searchBox} className="search" value={q} placeholder={t("A hospital, clinic or town…")} aria-label={t("Find a facility or town")}
              onChange={(e) => { setQ(e.target.value); setSearching(true); }} onFocus={() => setSearching(true)} onBlur={() => setTimeout(() => setSearching(false), 150)}
              onKeyDown={(e) => {
                if (e.key === "Escape") { setQ(""); e.currentTarget.blur(); }
                if (e.key === "Enter") {
                  const m = found.towns[0], f = found.facilities[0];
                  if (m || f) { setQ(""); e.currentTarget.blur(); if (m) pickTown(m); else pickFacility(f); }
                }
              }} />
            {searching && q.trim().length >= 2 && (
              <ul className="sugg">
                {found.towns.map((m) => (
                  <li key={`t${m.id}`}><button onMouseDown={() => { setQ(""); pickTown(m); }}><b>{m.name}</b><span>{t("town")} · {provinceOf(m)}</span></button></li>
                ))}
                {found.facilities.map((f) => (
                  <li key={f.i}><button onMouseDown={() => { setQ(""); pickFacility(f); }}><b>{f.name}</b><span>{[KIND_LABEL[f.kind], where(f)].filter(Boolean).join(" · ")}</span></button></li>
                ))}
                {!found.facilities.length && !found.towns.length && <li className="sugg-none">{t("Nothing found by that name.")}</li>}
              </ul>
            )}
          </div>
        </div>

        <aside className="fl-panel ty-panel glass fade-in">
          <div className="eyebrow">{t("Health · hospitals and hazards")}</div>
          <h1 className="ty-title">{t("Health")}</h1>
          <div className="hz-stats" style={{ marginTop: 4 }}>
            <div><b className="tabular">{data ? hospitals.length.toLocaleString() : "…"}</b><span>{t("hospitals and infirmaries")}</span></div>
            <div><b className="tabular">{data ? major.length.toLocaleString() : "…"}</b>
              <span data-tip={t("PhilHealth's levels: level 1 hospitals give basic care; level 2 add specialist departments and intensive care; level 3 are full teaching and referral centres.")}>{t("level 2 and 3 hospitals")}</span></div>
          </div>

          {data && (
            <button className="hz-alert" onClick={() => { setList("flood"); setMore(false); }}>
              <span className="mono">{t("Flood risk · level 2 and 3 hospitals")}</span>
              <b>{t("{n} of {total} sit where even a 5-year rain floods much of the land around them.", { n: majorOften.length, total: major.filter(mapped).length })}</b>
              <span className="faint">{t("{n} are in high or very high flood hazard in a 100-year rain.", { n: majorProne.length })}</span>
            </button>
          )}
          {failed && (
            <div className="hz-alert calm" style={{ cursor: "default" }}>
              <span className="mono">{t("Health data unavailable")}</span>
              <span>{t("The facility list could not be loaded.")}</span>
            </div>
          )}

          <div className="toggles fl-toggles">
            {(["admit", "centres", "other"] as Group[]).map((g) => (
              <label key={g}><input type="checkbox" checked={show[g]} onChange={(e) => setShow((s) => ({ ...s, [g]: e.target.checked }))} />
                {g === "admit" ? t("Hospitals and infirmaries") : g === "centres" ? t("Health centres and barangay health stations") : t("Clinics and birthing homes")}
                {colorBy === "type" && <span className="air-dot" aria-hidden style={{ background: KIND_COLOR[g === "admit" ? "hospital" : g === "centres" ? "health_centre" : "clinic"] }} />}
              </label>
            ))}
          </div>
          <div className="eyebrow" style={{ marginTop: 12 }}>{t("Colour")}</div>
          <div className="seg" style={{ marginTop: 6 }}>
            <button className={colorBy === "type" ? "on" : ""} onClick={() => setColorBy("type")}>{t("By type")}</button>
            <button className={colorBy === "flood" ? "on" : ""} onClick={() => setColorBy("flood")}>{t("By flood hazard")}</button>
          </div>
          {colorBy === "flood" && (
            <div className="fl-legend-row faint">
              {[0, 1, 2, 3, 4].map((l) => <span key={l}><i style={{ background: levelColor(l) }} />{LEVELS[l]}</span>)}
            </div>
          )}

          <div className="seg fl-tabs" role="tablist">
            {([["flood", t("Flood-prone")], ["danger", t("Other hazards")]] as [ListKey, string][]).map(([k, label]) => (
              <button key={k} role="tab" aria-selected={list === k} className={list === k ? "on" : ""} onClick={() => { setList(k); setMore(false); }}>{label}</button>
            ))}
          </div>

          {list === "flood" && data && (
            <>
              <p className="fl-note">{t("Hospitals and infirmaries where even a frequent (5-year) rain floods much of the land within 1 km, highest level first. The building itself may stand above the water; the roads to it may not.")}</p>
              <FacilityList items={floodList.slice(0, more ? 60 : 8)} sel={sel} onPick={pickFacility} where={where}
                note={(f) => LEVELS[f.flood5 ?? 0]} noteColor={(f) => levelColor(f.flood5)} />
              {floodList.length > 8 && !more && <button className="btn more-list" onClick={() => setMore(true)}>{t("Show the top 60 of {n}", { n: floodList.length.toLocaleString() })}</button>}
            </>
          )}
          {list === "danger" && data && (
            <>
              <p className="fl-note">{t("Hospitals and infirmaries inside a volcano's Permanent Danger Zone, within 2 km of an active fault, or in high landslide or storm-surge hazard.")}</p>
              <FacilityList items={dangerList.slice(0, more ? 60 : 8)} sel={sel} onPick={pickFacility} where={where}
                note={(f) => (f.pdz ? t("{name} danger zone", { name: pdzName(f.pdz) }) : hazardFlags(f).filter((x) => !x.includes("flood"))[0] ?? "")} />
              {dangerList.length > 8 && !more && <button className="btn more-list" onClick={() => setMore(true)}>{t("Show the top 60 of {n}", { n: dangerList.length.toLocaleString() })}</button>}
            </>
          )}
        </aside>

        {sel && data && (
          <div className="fl-card replay glass">
            <ShareButton kind="health" compact up className="fl-card-share" get={shareSelection} />
            <button className="btn fl-close" onClick={close} aria-label={t("Close")}>×</button>
            {sel.kind === "facility" && <FacilityCard f={sel.f} where={where(sel.f)} pdzName={pdzName} data={data} onPick={pickFacility} />}
            {sel.kind === "town" && <TownCard m={sel.muni} data={data} onPick={pickFacility} />}
          </div>
        )}
      </section>

      {data && munis && <ProvinceTable data={data} munis={munis} onTown={pickTown} />}

      <section className="page-section">
        <div className="section-head"><div><div className="eyebrow">{t("Reading this page")}</div><h2>{t("What this map can and cannot tell you")}</h2></div></div>
        <div className="method-grid">
          <div>
            <h3>{t("Where the facilities come from")}</h3>
            <p>{t("Positions come from OpenStreetMap, where volunteers have mapped {n} health facilities. Hospital levels, beds and ownership come from PhilHealth's list of accredited hospitals and infirmaries, matched to the map by name within each town. {matched} of PhilHealth's {total} entries were matched; {approx} more are not on the map yet and are drawn as hollow rings at their town's centre.", {
              n: (data?.stats.osm ?? 0).toLocaleString(), matched: (data?.stats.matched ?? 0).toLocaleString(), total: (data?.stats.philhealth ?? 0).toLocaleString(), approx: (data?.stats.approx ?? 0).toLocaleString() })}</p>
          </div>
          <div>
            <h3>{t("What the hazard ratings mean")}</h3>
            <p>{t("Each facility is rated on the land within 1 km of it, on the same scale as a point in the area lookup: UP NOAH's flood, storm surge and landslide maps, PHIVOLCS danger zones, and the distance to mapped active faults. A high flood rating means the area around a hospital floods; the building itself may be raised, but patients and staff may not be able to reach it.")}</p>
          </div>
          <div>
            <h3>{t("What is missing")}</h3>
            <p>{t("Waiting times, free beds and the quality of care are not published anywhere this site can read, so they are not shown. Small clinics and barangay health stations are mapped unevenly: a place with none on the map may still have them. In an emergency, call ahead or call 911.")}</p>
          </div>
        </div>
        <p className="faint" style={{ fontSize: 12, marginTop: 24 }}>
          {tx("Sources: facility positions © <osm>OpenStreetMap ↗</osm> contributors (ODbL), via the Humanitarian OpenStreetMap Team's export on the Humanitarian Data Exchange; PhilHealth list of accredited hospitals and infirmaries, updated {date}; UP NOAH hazard maps; PHIVOLCS; GEM active faults. Built {built}. Independent project, not a government service.", {
            date: data?.sources.philhealth.updatedAsOf ?? "n/a", built: updated }, {
            osm: (c) => <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">{c}</a>,
          })}
          {" "}<Link to="/methodology#health">{t("How it was built →")}</Link>
        </p>
      </section>
    </div>
  );
}

function FacilityList({ items, sel, onPick, where, note, noteColor }: {
  items: Facility[]; sel: Selection; onPick: (f: Facility) => void; where: (f: Facility) => string;
  note: (f: Facility) => string; noteColor?: (f: Facility) => string;
}) {
  return (
    <ul className="qlist">
      {items.map((f) => (
        <li key={f.i}>
          <button className={`qrow fl-row hl-row ${sel?.kind === "facility" && sel.f.i === f.i ? "on" : ""}`} onClick={() => onPick(f)}>
            <b className="tabular fl-mm" style={{ color: KIND_COLOR[f.kind] }}>{f.kind === "hospital" && f.level ? `L${f.level}` : f.kind === "infirmary" ? "INF" : "·"}</b>
            <span>{f.name}<small className="faint"> · {where(f)}</small></span>
            <span className="mono faint" style={noteColor ? { color: noteColor(f) } : undefined}>{note(f)}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function Rating({ label, level, why }: { label: string; level: number | null; why?: string }) {
  return (
    <div className="lvl">
      <div className="lvl-top"><span>{label}</span><b style={{ color: (level ?? 0) >= 3 ? "var(--ember-5)" : "var(--ink-1)" }}>{level == null ? t("not mapped") : LEVELS[level]}</b></div>
      <div className="lvl-bar">{[0, 1, 2, 3, 4].map((i) => <i key={i} style={{ background: level != null && i <= level ? levelColor(level) : "rgba(255,255,255,0.07)" }} />)}</div>
      {why && <div className="lvl-why">{why}</div>}
    </div>
  );
}

function FacilityCard({ f, where, pdzName, data, onPick }: { f: Facility; where: string; pdzName: (s: string | null) => string; data: HealthData; onPick: (f: Facility) => void }) {
  const own = ownLabel(f);
  const facts = [facilityType(f), own, f.beds ? t("{n} beds", { n: f.beds.toLocaleString() }) : null].filter(Boolean).join(" · ");
  const alt = useMemo(() => nearest(data.facilities, f.lat, f.lon, (x) => x.i !== f.i && admits(x) && !x.approx, 3), [data, f]);
  const url = osmUrl(f);
  return (
    <>
      <div className="eyebrow">{where}</div>
      <div className="replay-name">{f.name}</div>
      <p className="fl-forecast" style={{ marginTop: 4 }}>{facts}</p>
      {f.approx ? (
        <p className="fl-forecast">{t("This facility is in PhilHealth's list but not yet on OpenStreetMap, so it is drawn at its town's centre and its hazards are not rated.")}</p>
      ) : (
        <>
          <Rating label={t("Flooding, 100-year rain")} level={f.flood} why={t("Within 1 km, on the area lookup's scale")} />
          <Rating label={t("Flooding, 5-year rain")} level={f.flood5} why={t("Frequent heavy rain: a sign the roads around it flood often")} />
          {f.surge != null && f.surge > 0 && <Rating label={t("Storm surge")} level={f.surge} />}
          <Rating label={t("Landslide")} level={f.slide} />
          {f.pdz && <p className="fl-forecast">{tx("<b>Inside {name}'s Permanent Danger Zone.</b> PHIVOLCS advises no one to stay there.", { name: pdzName(f.pdz) }, { b: (c) => <b style={{ color: "var(--ember-5)" }}>{c}</b> })}</p>}
          {f.faultKm != null && <p className="fl-forecast">{t("The nearest mapped active fault is {km} km away.", { km: km(f.faultKm) })}</p>}
        </>
      )}
      {alt.length > 0 && (
        <>
          <p className="fl-forecast" style={{ marginBottom: 2 }}>{t("Nearest other hospitals:")}</p>
          <ul className="fl-towns">
            {alt.map(({ f: x, km: d }) => (
              <li key={x.i}><button onClick={() => onPick(x)}>
                <i style={{ background: KIND_COLOR[x.kind] }} /><span>{x.name}<small className="faint"> · {facilityType(x)}</small></span><span className="mono faint">{km(d)} km</span></button></li>
            ))}
          </ul>
        </>
      )}
      {!f.approx && <Link className="dz-link" to={`/place?lat=${f.lat.toFixed(5)}&lon=${f.lon.toFixed(5)}&name=${encodeURIComponent(f.name)}`}>{t("Full hazard report for this spot →")}</Link>}
      <p className="faint" style={{ fontSize: 11, margin: "8px 0 0" }}>
        {f.ph ? t("Level, beds and ownership: PhilHealth.") : t("Not in PhilHealth's list of accredited hospitals.")}
        {url && <>{" "}<a href={url} target="_blank" rel="noreferrer">{t("On OpenStreetMap ↗")}</a></>}
      </p>
    </>
  );
}

function TownCard({ m, data, onPick }: { m: Muni; data: HealthData; onPick: (f: Facility) => void }) {
  const here = data.facilities.filter((f) => f.muni === m.id);
  const counts = (["hospital", "infirmary", "health_centre", "bhs", "birthing", "clinic"] as Kind[]).map((k) => [k, here.filter((f) => f.kind === k).length] as const).filter(([, n]) => n > 0);
  const admitting = here.filter(admits).sort((a, b) => (b.level ?? 0) - (a.level ?? 0) || (b.beds ?? 0) - (a.beds ?? 0));
  const care = nearestCare(data.facilities, m.lat, m.lon);
  const row = (label: string, x: { f: Facility; km: number } | null) => x && (
    <li key={label}><button onClick={() => onPick(x.f)}><i style={{ background: KIND_COLOR[x.f.kind] }} /><span>{label}<small className="faint"> · {x.f.name}</small></span><span className="mono faint">{km(x.km)} km</span></button></li>
  );
  return (
    <>
      <div className="eyebrow">{provinceOf(m)}</div>
      <div className="replay-name">{m.name}</div>
      <p className="fl-forecast">{counts.length ? counts.map(([k, n]) => `${n} ${n === 1 ? KIND_LABEL[k].toLowerCase() : KIND_PLURAL[k].toLowerCase()}`).join(" · ") : t("No health facility is mapped in this town yet.")}</p>
      {admitting.length > 0 && (
        <ul className="fl-towns">
          {admitting.slice(0, 5).map((f) => (
            <li key={f.i}><button onClick={() => onPick(f)}><i style={{ background: f.approx ? "transparent" : levelColor(f.flood), border: f.approx ? "1px solid var(--ink-3)" : undefined }} />
              <span>{f.name}<small className="faint"> · {facilityType(f)}</small>
                {hazardFlags(f)[0] && <small className="hl-flag">{hazardFlags(f)[0]}</small>}</span><span /></button></li>
          ))}
        </ul>
      )}
      <p className="fl-forecast" style={{ marginBottom: 2 }}>{t("Nearest care from the town centre, in a straight line:")}</p>
      <ul className="fl-towns">
        {row(t("Any hospital"), care.anyHospital)}
        {row(t("Level 2 or 3"), care.level2)}
        {row(t("Level 3"), care.level3)}
        {row(t("Government hospital"), care.publicHospital)}
      </ul>
      <Link className="dz-link" to={`/place?muni=${m.id}`}>{t("Full hazard dossier →")}</Link>
    </>
  );
}

/* Provinces by how many of their hospitals sit in flood-prone land. */
function ProvinceTable({ data, munis, onTown }: { data: HealthData; munis: Map<number, Muni>; onTown: (m: Muni) => void }) {
  const [all, setAll] = useState(false);
  const rows = useMemo(() => {
    const by = new Map<string, { province: string; n: number; prone: number; often: number; major: number; majorOften: number; worst: Muni | null; worstN: number }>();
    const perTown = new Map<number, number>();
    for (const f of data.facilities) {
      if (!admits(f) || f.approx) continue;
      const m = munis.get(f.muni);
      if (!m) continue;
      const p = provinceOf(m);
      const r = by.get(p) ?? { province: p, n: 0, prone: 0, often: 0, major: 0, majorOften: 0, worst: null, worstN: 0 };
      r.n++;
      if (floodProne(f)) r.prone++;
      if (floodsOften(f)) { r.often++; perTown.set(m.id, (perTown.get(m.id) ?? 0) + 1); }
      if (f.kind === "hospital" && (f.level ?? 0) >= 2) { r.major++; if (floodsOften(f)) r.majorOften++; }
      const tn = perTown.get(m.id) ?? 0;
      if (tn > r.worstN) { r.worst = m; r.worstN = tn; }
      by.set(p, r);
    }
    return [...by.values()].filter((r) => r.n >= 3).sort((a, b) => b.often / b.n - a.often / a.n || b.often - a.often);
  }, [data, munis]);
  return (
    <section className="page-section">
      <div className="section-head">
        <div>
          <div className="eyebrow">{t("By province")}</div>
          <h2>{t("Where hospitals stand in flood water")}</h2>
          <p>{t("The share of each province's hospitals and infirmaries where even a 5-year rain floods much of the land within 1 km. Provinces with at least three mapped hospitals.")}</p>
        </div>
      </div>
      <div className="card" style={{ padding: 6, overflowX: "auto" }}>
        <table className="data-table">
          <thead><tr><th>{t("Province")}</th><th>{t("Hospitals mapped")}</th><th>{t("Flood in a 5-year rain")}</th><th>{t("Of them level 2 or 3")}</th><th>{t("Most affected town")}</th></tr></thead>
          <tbody>
            {rows.slice(0, all ? rows.length : 15).map((r) => (
              <tr key={r.province}>
                <td>{r.province}</td><td className="tabular">{r.n}</td>
                <td className="tabular">{r.often} <span className="faint">({Math.round((r.often / r.n) * 100)}%)</span></td>
                <td className="tabular">{r.majorOften} <span className="faint">{t("of {n}", { n: r.major })}</span></td>
                <td>{r.worst ? <button className="link-btn" onClick={() => onTown(r.worst!)}>{r.worst.name}</button> : <span className="faint">n/a</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.length > 15 && !all && <button className="btn more-list" onClick={() => setAll(true)}>{t("Show all {n} provinces", { n: rows.length })}</button>}
    </section>
  );
}
