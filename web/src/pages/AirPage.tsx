import { useFrame, useThree } from "@react-three/fiber";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import * as THREE from "three";
import { Hud } from "../components/Hud";
import { DayBars, dayName, weekday } from "../components/AirBars";
import { ShareButton } from "../components/ShareButton";
import type { AirBacktest, AirModel, AirProvince, AirWatch, FireTown, Gas, GasVolcano } from "../lib/air";
import {
  AIR_CLASS, AIR_PHRASE, AIR_TINT, COMPASS_NAME, airAt, airByProvince, downwindOf, fireCounts, firesByTown, freshAir, loadAirBacktest, loadAirWatch,
  provinceOf, windHeight,
} from "../lib/air";
import { IS_PHONE } from "../lib/device";
import { fmtDate, timeAgo } from "../lib/format";
import type { Muni } from "../lib/hazards";
import { loadMuniShape, loadMunis, muniAt } from "../lib/hazards";
import { t, tx } from "../lib/i18n";
import PAGES from "../lib/pages.json";
import { viewUrl, type Shareable } from "../lib/share";
import { useSize } from "../lib/useSize";
import { AIR_FILL, AIR_HATCH, AirLayer, FIRE_COLOR, FireDots, GAS_COLOR, GasWedge, VOLCANIC_HEAT } from "../three/AirLayer";
import { GeoOutline } from "../three/GeoOutline";
import { MapStage, useMap, type MapApi } from "../three/MapStage";
import { LabelProjector, labelRef, useLabelRefs, type LabelAnchor, type LabelRefs } from "../three/ScreenLabels";

const R = 6378137;
const compass = (name: string) => COMPASS_NAME[name] ?? name;
const times = (x: number) => (x >= 10 ? Math.round(x).toString() : x.toFixed(1).replace(/\.0$/, ""));

/* a province is kept by name: its figures are looked up again for whichever day is showing */
type Selection = { kind: "town"; muni: Muni } | { kind: "province"; name: string } | { kind: "volcano"; v: GasVolcano } | null;
type ListKey = "air" | "gas" | "fires";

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

function Anchors({ items, refs }: { items: { id: string; lat: number; lon: number }[]; refs: LabelRefs }) {
  const { project } = useMap();
  const anchors = useMemo<LabelAnchor[]>(() => items.map((p, i) => {
    const q = project(p.lon, p.lat);
    return { id: p.id, pos: [q.x, 0.2, q.z], box: "above", yields: i > 0 };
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

function Spin() { useFrame(() => null); return null; } // keeps the canvas ticking while overlays fade and embers pulse

export function AirPage() {
  const [munis, setMunis] = useState<Map<number, Muni> | null>(null);
  const [watch, setWatch] = useState<AirWatch | null>(null);
  const [failed, setFailed] = useState(false);
  const [test, setTest] = useState<AirBacktest | null>(null);
  const [day, setDay] = useState<number | null>(null);
  const [showAir, setShowAir] = useState(true);
  const [showFires, setShowFires] = useState(true);
  const [showGas, setShowGas] = useState(true);
  const [list, setList] = useState<ListKey>("air");
  const [sel, setSel] = useState<Selection>(null);
  const [more, setMore] = useState(false);
  const [ready, setReady] = useState(false);
  const [params] = useSearchParams();
  const map = useRef<MapApi>(null);
  const canvasBox = useRef<HTMLDivElement>(null);
  const refs = useLabelRefs();

  useEffect(() => {
    document.title = t(PAGES.air.title);
    window.scrollTo(0, 0);
    loadMunis().then(setMunis);
    loadAirWatch().then((w) => setWatch(freshAir(w))).catch(() => setFailed(true));
    loadAirBacktest().then(setTest).catch(() => null);
  }, []);

  const air = watch?.air ?? null, fires = watch?.fires ?? null, gas = watch?.gas ?? null;
  const d = air ? day ?? air.today : 0;
  const provinces = useMemo(() => (air && munis ? airByProvince(air, munis, d) : []), [air, munis, d]);
  const fireTowns = useMemo(() => (fires && munis ? firesByTown(fires, munis) : []), [fires, munis]);
  const fireStats = useMemo(() => (fires ? fireCounts(fires) : null), [fires]);
  // the gas watch covers today and two days ahead: follow the day picker while it can, else show today
  const gasDate = gas && air && gas.volcanoes[0]?.days.some((x) => x.date === air.days[d]) ? air.days[d] : gas?.volcanoes[0]?.days[0]?.date ?? "";
  const taal = gas?.volcanoes.find((v) => v.slug === "taal") ?? null;
  const vogToday = taal?.vogWatch?.find((x) => x.date === gasDate)?.favourable ?? false;

  const worst = provinces[0];
  const selP = sel?.kind === "province" ? provinces.find((p) => p.province === sel.name) ?? null : null;
  const townsAt = (min: number) => provinces.reduce((s, p) => s + (air ? p.towns.filter((m) => (airAt(air, m.lat, m.lon, d)?.mean ?? 0) > min).length : 0), 0);
  const unhealthyTowns = useMemo(() => (air ? townsAt(air.denr[1]) : 0), [provinces]); // eslint-disable-line react-hooks/exhaustive-deps
  const fairTowns = useMemo(() => (air ? townsAt(air.denr[0]) : 0), [provinces]); // eslint-disable-line react-hooks/exhaustive-deps

  const freeArea = () => {
    const box = canvasBox.current?.getBoundingClientRect();
    const panel = document.querySelector(".fl-panel")?.getBoundingClientRect();
    if (!box || window.innerWidth <= 720) return { left: 18, right: 18, top: 70, bottom: 30 };
    return { left: panel ? panel.right - box.left + 32 : 40, right: 48, top: 110, bottom: 250 };
  };
  const fit = (pts: { lat: number; lon: number }[], tiltDeg = 34) => map.current?.fitPoints(pts, { tiltDeg, azimuthDeg: 10, seconds: 1.6, padding: freeArea() });
  const toTop = () => { if (window.scrollY > 40) window.scrollTo({ top: 0, behavior: "smooth" }); };

  const pickTown = useCallback((m: Muni) => {
    setSel({ kind: "town", muni: m });
    toTop();
    const [w, s, e, n] = m.bbox ?? [m.lon - 0.05, m.lat - 0.05, m.lon + 0.05, m.lat + 0.05];
    const padLat = Math.max(0.12, (n - s) * 0.6), padLon = Math.max(0.12, (e - w) * 0.6);
    fit([{ lat: s - padLat, lon: w - padLon }, { lat: n + padLat, lon: e + padLon }, { lat: s - padLat, lon: e + padLon }, { lat: n + padLat, lon: w - padLon }], 38);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const pickProvince = (p: AirProvince) => {
    setSel({ kind: "province", name: p.province });
    toTop();
    const pad = 0.15;
    fit(p.towns.flatMap((m) => [{ lat: m.lat - pad, lon: m.lon - pad }, { lat: m.lat + pad, lon: m.lon + pad }]));
  };
  const pickVolcano = (v: GasVolcano) => {
    setSel({ kind: "volcano", v });
    toTop();
    const reach = ((gas?.wedgeKm ?? 40) * 1.25) / 111;
    fit([{ lat: v.lat - reach, lon: v.lon - reach }, { lat: v.lat + reach, lon: v.lon + reach }, { lat: v.lat - reach, lon: v.lon + reach }, { lat: v.lat + reach, lon: v.lon - reach }], 36);
  };
  const close = () => { setSel(null); map.current?.home(1.4); };
  const onMapPick = useCallback((lat: number, lon: number) => { muniAt(lat, lon).then((m) => { if (m) pickTown(m); }); }, [pickTown]);

  // deep links: /air?town=<id>, ?province=<name>, ?volcano=<slug>, or ?show=gas|fires to open a list
  const linked = useRef(false);
  useEffect(() => {
    if (linked.current || !ready || !munis || !watch) return;
    linked.current = true;
    const town = Number(params.get("town")), prov = params.get("province"), slug = params.get("volcano"), show = params.get("show");
    if (show === "gas" || show === "fires") setList(show);
    if (town && munis.get(town)) pickTown(munis.get(town)!);
    else if (prov) { const p = provinces.find((x) => x.province === prov); if (p) pickProvince(p); }
    else if (slug) { const v = gas?.volcanoes.find((x) => x.slug === slug); if (v) { setList("gas"); pickVolcano(v); } }
  }, [ready, munis, watch, provinces, params]); // eslint-disable-line react-hooks/exhaustive-deps

  /** What a shared link says about the town, province or volcano on screen, and an address that reopens it. */
  const shareSelection = (): Shareable => {
    const title = document.title;
    if (sel?.kind === "town") return { title, url: viewUrl("/air", { town: sel.muni.id }),
      text: t("{town}: the air quality outlook, fires seen nearby and volcanic gas.", { town: sel.muni.name }) };
    if (selP) return { title, url: viewUrl("/air", { province: selP.province }),
      text: t("{province}: fine-particle haze up to {pm} µg/m³ as a daily average ({level}).", { province: selP.province, pm: selP.mean, level: AIR_PHRASE[selP.cls] }) };
    if (sel?.kind === "volcano") return { title, url: viewUrl("/air", { volcano: sel.v.slug }),
      text: t("{name} is releasing {so2} tonnes of sulfur dioxide a day. See where the wind is carrying it.", { name: sel.v.name, so2: sel.v.so2.toLocaleString() }) };
    return { title, url: viewUrl("/air"), text: t("Haze, fires seen from space and volcanic gas across the Philippines, with a forecast for the days ahead.") };
  };

  const hazy = !sel && showAir && air ? provinces.filter((p) => p.mean >= air.who).slice(0, IS_PHONE ? 2 : 3) : [];
  const gasLabels = showGas && gas && sel?.kind !== "town" ? gas.volcanoes.slice(0, IS_PHONE ? 3 : 4) : [];
  const updated = (iso: string) => new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Manila" });
  const nothing = watch && !air && !fires && !gas;

  return (
    <div className="vpage floods air">
      <section className="vhero">
        <div className="vhero-canvas" ref={canvasBox}>
          <MapStage ref={map} fixed={false} onReady={() => setReady(true)}>
            <Spin />
            {air && <AirLayer air={air} day={d} on={showAir} />}
            {gas && showGas && gas.volcanoes.map((v) => (
              <GasWedge key={v.slug} volcano={v} date={gasDate} wedgeDeg={gas.wedgeDeg} wedgeKm={gas.wedgeKm} calmKm={gas.calmKm} strong={sel?.kind === "volcano" && sel.v.slug === v.slug} />
            ))}
            {fires && <FireDots points={fires.points} on={showFires} />}
            <MapPick onPick={onMapPick} />
            {sel?.kind === "town" && <TownOutline id={sel.muni.id} />}
            <Anchors refs={refs} items={[
              ...hazy.map((p, i) => ({ id: `a${i}`, lat: p.lat, lon: p.lon })),
              ...gasLabels.map((v) => ({ id: `g-${v.slug}`, lat: v.lat, lon: v.lon })),
            ]} />
          </MapStage>
          <div className="labels-layer local">
            {hazy.map((p, i) => (
              <div key={p.province} ref={labelRef(refs, `a${i}`)} className="label-anchor">
                <button className="map-label rain-label" onClick={() => pickProvince(p)}>
                  <span>{p.province}</span>
                  <b className="wide" style={{ background: AIR_TINT[p.cls] }}>{p.mean}</b>
                </button>
              </div>
            ))}
            {gasLabels.map((v) => (
              <div key={v.slug} ref={labelRef(refs, `g-${v.slug}`)} className="label-anchor">
                <button className="map-label rain-label" onClick={() => pickVolcano(v)}>
                  <span>{v.name}</span>
                  <b className="wide" style={{ background: GAS_COLOR }}>SO₂ {v.so2.toLocaleString()}</b>
                </button>
              </div>
            ))}
          </div>
        </div>
        <div className="vhero-shade" />
        <Hud label={`AIR · CAMS PM2.5 ${air ? fmtDate(air.generatedAt.slice(0, 10)).toUpperCase() : "UNAVAILABLE"} · ${fireStats ? `${fireStats.total} HEAT DETECTIONS 7D` : "FIRES UNAVAILABLE"}`} />

        <aside className="fl-panel ty-panel glass fade-in">
          <div className="eyebrow">{t("Air · haze, fires and volcanic gas")}</div>
          <h1 className="ty-title">{t("Air")}</h1>
          <div className="hz-stats" style={{ marginTop: 4 }}>
            <div><b className="tabular">{air && worst ? worst.mean : "…"}<small> µg/m³</small></b>
              <span data-tip={t("PM2.5 is fine particles, the part of haze and smoke that reaches deep into the lungs. This is the highest daily average in any model square over land, in micrograms per cubic metre.")}>{t("highest daily PM2.5")}</span></div>
            <div><b className="tabular">{fireStats ? fireStats.last24 : "…"}</b><span>{t("fires seen from space in 24 hours")}</span></div>
          </div>

          {air && worst && (
            <button className={`hz-alert air-alert ${unhealthyTowns ? "" : "calm"}`} onClick={() => { setList("air"); setMore(false); }}>
              <span className="mono">{unhealthyTowns ? t("Unhealthy air") : fairTowns ? t("Fair air in places") : t("Good air everywhere")} · {dayName(air, d, true)}</span>
              {unhealthyTowns ? (
                <b>{unhealthyTowns === 1 ? t("{n} town is in a square averaging more than 35 µg/m³, unhealthy for sensitive groups or worse.", { n: unhealthyTowns }) : t("{n} towns are in squares averaging more than 35 µg/m³, unhealthy for sensitive groups or worse.", { n: unhealthyTowns.toLocaleString() })}</b>
              ) : fairTowns ? (
                <span>{fairTowns === 1 ? t("{n} town is in a square averaging 25 to 35 µg/m³. None reaches the unhealthy bands.", { n: fairTowns }) : t("{n} towns are in squares averaging 25 to 35 µg/m³. None reaches the unhealthy bands.", { n: fairTowns.toLocaleString() })}</span>
              ) : <span>{t("No square over land averages more than 25 µg/m³. The haziest is {pm}, around {place}.", { pm: worst.mean, place: worst.province })}</span>}
            </button>
          )}
          {taal && (taal.vogReported || vogToday) && (
            <button className="hz-alert gas-alert" onClick={() => { setList("gas"); pickVolcano(taal); }}>
              <span className="mono">{t("Vog watch · Taal")}</span>
              <b>{taal.vogReported ? t("PHIVOLCS reported vog in its latest Taal bulletin.") : t("Taal is releasing a lot of gas and the air is calm: the conditions vog has been reported in.")}</b>
            </button>
          )}
          {(failed || nothing) && (
            <div className="hz-alert calm" style={{ cursor: "default" }}>
              <span className="mono">{t("Air watch unavailable")}</span>
              <span>{t("The latest air data could not be loaded, or is too old to show as current.")}</span>
            </div>
          )}

          {air && (
            <>
              <div className="eyebrow" style={{ marginTop: 14 }}>{t("Day")}</div>
              <div className="seg air-days" style={{ marginTop: 6 }}>
                {air.days.map((iso, i) => (
                  <button key={iso} className={d === i ? "on" : ""} onClick={() => setDay(i)} data-tip={weekday(iso)}>{dayName(air, i)}</button>
                ))}
              </div>
            </>
          )}
          <div className="toggles fl-toggles">
            {air && <label><input type="checkbox" checked={showAir} onChange={(e) => setShowAir(e.target.checked)} /> {t("Haze (PM2.5)")}
              <span className="fl-ramp" aria-hidden>{AIR_FILL.map((c) => <i key={c} style={{ background: c }} />)}</span><span className="faint">{air.edges.join(", ")}+ µg/m³</span></label>}
            {fires && <label><input type="checkbox" checked={showFires} onChange={(e) => setShowFires(e.target.checked)} /> {t("Fires, last 7 days")}
              <span className="air-dot" aria-hidden style={{ background: FIRE_COLOR }} /><span className="faint">{t("bright = last 24 hours")}</span></label>}
            {gas && <label><input type="checkbox" checked={showGas} onChange={(e) => setShowGas(e.target.checked)} /> {t("Volcanic gas, downwind")}
              <span className="air-wedge" aria-hidden /><span className="faint">{t("{km} km", { km: gas.wedgeKm })}</span></label>}
          </div>

          <div className="seg fl-tabs" role="tablist">
            {([["air", t("Air quality")], ["gas", t("Volcanic gas")], ["fires", t("Fires")]] as [ListKey, string][]).map(([k, label]) => (
              <button key={k} role="tab" aria-selected={list === k} className={list === k ? "on" : ""} onClick={() => { setList(k); setMore(false); }}>{label}</button>
            ))}
          </div>

          {list === "air" && (air ? (
            <>
              <p className="fl-note">{t("Each province's haziest model square, as a daily average. A model estimate in 45 km squares, not a reading at your door. Updated {time} PHT.", { time: updated(air.generatedAt) })}</p>
              <ul className="qlist">
                {provinces.slice(0, more ? 90 : 8).map((p) => (
                  <li key={p.province}>
                    <button className={`qrow fl-row ${sel?.kind === "province" && sel.name === p.province ? "on" : ""}`} onClick={() => pickProvince(p)}>
                      <b className="tabular fl-mm" style={{ color: AIR_TINT[p.cls] }}>{p.mean}<small> µg</small></b>
                      <span>{p.province}<small className="faint"> · {AIR_CLASS[p.cls]}</small></span>
                      <span className="mono faint" data-tip={t("The worst single hour of the day in that square.")}>{t("peak {pm}", { pm: p.peak })}</span>
                    </button>
                  </li>
                ))}
              </ul>
              {provinces.length > 8 && !more && <button className="btn more-list" onClick={() => setMore(true)}>{t("Show all {n} provinces", { n: provinces.length })}</button>}
            </>
          ) : <p className="fl-note">{t("The air quality model is unavailable right now.")}</p>)}

          {list === "gas" && (gas ? (
            <>
              <p className="fl-note">{t("Sulfur dioxide measured by PHIVOLCS, and where the wind above each volcano is carrying it. Vog needs calm, humid air as well as gas. Updated {time} PHT.", { time: updated(gas.generatedAt) })}</p>
              <ul className="qlist">
                {gas.volcanoes.map((v) => {
                  const g = v.days.find((x) => x.date === gasDate) ?? v.days[0];
                  return (
                    <li key={v.slug}>
                      <button className={`qrow fl-row air-gas-row ${sel?.kind === "volcano" && sel.v.slug === v.slug ? "on" : ""}`} onClick={() => pickVolcano(v)}>
                        <b className="tabular fl-mm" style={{ color: GAS_COLOR }}>{v.so2.toLocaleString()}<small> t/d</small></b>
                        <span>{v.name}<small className="faint"> · {g.calm ? t("calm air") : t("toward the {direction}", { direction: compass(g.towardName) })}</small></span>
                        <span className="mono faint">{g.calm ? "" : `${Math.round(g.speed)} km/h`}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </>
          ) : <p className="fl-note">{t("The volcanic gas watch is unavailable right now.")}</p>)}

          {list === "fires" && (fires && fireStats ? (
            <>
              <p className="fl-note">{t("Towns with the most heat detections in 7 days, from the VIIRS satellite instruments. A detection can be a grass or forest fire, burning fields or a dump, or an industrial flare. Updated {time} PHT.", { time: updated(fires.generatedAt) })}</p>
              <ul className="qlist">
                {fireTowns.slice(0, more ? 40 : 8).map((f) => (
                  <li key={f.muni.id}>
                    <button className={`qrow fl-row ${sel?.kind === "town" && sel.muni.id === f.muni.id ? "on" : ""}`} onClick={() => pickTown(f.muni)}>
                      <b className="tabular fl-mm" style={{ color: f.n24 ? FIRE_COLOR : undefined }}>{f.n}</b>
                      <span>{f.muni.name}<small className="faint"> · {provinceOf(f.muni)}</small></span>
                      <span className="mono faint">{timeAgo(f.latest, true)}</span>
                    </button>
                  </li>
                ))}
              </ul>
              {fireTowns.length > 8 && !more && <button className="btn more-list" onClick={() => setMore(true)}>{t("Show the top 40")}</button>}
              {!fireTowns.length && <p className="fl-note">{t("No fires were detected on land in the last 7 days.")}</p>}
            </>
          ) : <p className="fl-note">{t("Fire detections are unavailable right now.")}</p>)}
        </aside>

        {sel && (
          <div className="fl-card replay glass">
            <ShareButton kind="air" compact up className="fl-card-share" get={shareSelection} />
            <button className="btn fl-close" onClick={close} aria-label={t("Close")}>×</button>
            {sel.kind === "town" && <TownCard m={sel.muni} air={air} day={d} onDay={setDay} gas={gas} gasDate={gasDate} fire={fireTowns.find((f) => f.muni.id === sel.muni.id)} />}
            {selP && air && <ProvinceCard p={selP} air={air} day={d} onDay={setDay} onTown={pickTown} />}
            {sel.kind === "volcano" && gas && <VolcanoCard v={sel.v} gas={gas} date={gasDate} munis={munis} onTown={pickTown} />}
          </div>
        )}
      </section>

      {gas && (
        <section className="page-section">
          <div className="section-head">
            <div>
              <div className="eyebrow">{t("Volcanic gas")}</div>
              <h2>{t("Vog at Taal, and what goes with it")}</h2>
              <p>{t("Vog is volcanic smog: sulfur dioxide from a volcano turning into a haze of acid droplets. PHIVOLCS notes it in the daily Taal bulletin when it is seen.")}</p>
            </div>
          </div>
          {test?.vogHistory && <div className="card ts-card"><VogMonths h={test.vogHistory} /></div>}
          {test && (
            <div className="method-grid" style={{ marginTop: 22 }}>
              <div>
                <h3>{t("A lot of gas is needed, but it is not enough")}</h3>
                <p>{t("PHIVOLCS noted vog in {vog} of {all} Taal bulletins since {year}, mostly from June to October. On {share} of those days Taal was releasing 1,000 tonnes of sulfur dioxide a day or more. But most days with that much gas had no vog.", {
                  vog: test.vogHistory.vogDays, all: test.vogHistory.bulletins.toLocaleString(), year: test.vogHistory.from.slice(0, 4), share: `${Math.round(test.vogHistory.above1000.shareOfVogDays * 100)}%` })}</p>
              </div>
              {test.vogWeather && (
                <div>
                  <h3>{t("Calm air is the other half")}</h3>
                  <p>{t("On vog days the wind at Taal averaged {vog} km/h; on other days, {other} km/h. So this page flags a day when Taal's gas is at 1,000 tonnes or more and the wind averages 8 km/h or less. In the record, vog was noted on {hit} of such days, against {base} of all days, and {caught} of vog days were days like that.", {
                    vog: test.vogWeather.windOnVogDays.median, other: test.vogWeather.windOnOtherDays.median,
                    hit: `${Math.round(test.vogWeather.rule.vogOnFlagged * 100)}%`, base: `${Math.round(test.vogWeather.rule.vogOnAllDays * 100)}%`, caught: `${Math.round(test.vogWeather.rule.vogDaysCaught * 100)}%` })}</p>
                </div>
              )}
            </div>
          )}
          {test && Object.keys(test.drift).length > 0 && (
            <>
              <h3 style={{ marginTop: 26 }}>{t("Does the wind say where the gas goes?")}</h3>
              <p className="section-note">{t("PHIVOLCS records the direction each volcano's plume drifted. The table compares that with a weather model's daytime wind above the volcano on the same day, at the height that agreed best. The last column is the test to beat: assuming the plume always goes the way it most often does.")}</p>
              <div className="card" style={{ padding: 6, overflowX: "auto" }}>
                <table className="data-table">
                  <thead><tr><th>{t("Volcano")}</th><th>{t("Days compared")}</th><th>{t("Wind height used")}</th><th>{t("Wind within 45° of the drift")}</th><th>{t("Usual direction, every day")}</th></tr></thead>
                  <tbody>
                    {Object.entries(test.drift).map(([slug, r]) => (
                      <tr key={slug}><td>{r.name}</td><td className="tabular">{r.days.toLocaleString()}</td><td>{windHeight(r.best)}</td>
                        <td className="tabular">{Math.round(r.levels[r.best].within45 * 100)}%</td><td className="tabular">{Math.round(r.usualWithin45 * 100)}% <span className="faint">({compass(r.usualDrift)})</span></td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </section>
      )}

      {fires && fireStats && munis && (
        <section className="page-section">
          <div className="section-head">
            <div>
              <div className="eyebrow">{t("Fires")}</div>
              <h2>{t("Heat seen from space this week")}</h2>
              <p>{t("{n} detections on land in the last 7 days, {recent} of them in the last 24 hours. {volcanic} more sit on active volcanoes and are counted as volcanic heat, not fire.", {
                n: fireStats.total.toLocaleString(), recent: fireStats.last24.toLocaleString(), volcanic: fireStats.volcanic.toLocaleString() })}</p>
            </div>
          </div>
          <div className="card ts-card"><FireDays days={fireStats.byDay} /></div>
          <FireProvinces towns={fireTowns} />
        </section>
      )}

      <section className="page-section">
        <div className="section-head"><div><div className="eyebrow">{t("Reading this page")}</div><h2>{t("What a model and a satellite can tell you")}</h2></div></div>
        <div className="method-grid">
          <div>
            <h3>{t("The haze map is a regional estimate")}</h3>
            <p>{t("It comes from the Copernicus atmosphere model, which follows smoke, dust and pollution around the globe in squares about 45 km across. It shows haze building over a region and where it will drift over the next days. It cannot see one street or tell two districts of a city apart, and air beside a busy road is usually worse than its square's average.")}</p>
          </div>
          <div>
            <h3>{t("Fires are heat, whatever the cause")}</h3>
            <p>{t("The satellites pass twice a day and mark every 375 m patch hot enough to stand out. Small or short fires, and fires under cloud, are missed. Factories and flares can show up as fires. Heat within {km} km of an active volcano is drawn pale and left out of the counts.", { km: fires?.volcanoKm ?? 6 })}</p>
          </div>
          <div>
            <h3>{t("The gas wedge shows direction, not strength")}</h3>
            <p>{t("It marks the towns within {km} km in the direction the wind is blowing from the volcano, {deg}° to either side. It does not say how much gas reaches the ground. When the wind is under {calm} km/h it has no clear direction, and the page shows a {near} km ring around the volcano.", {
              km: gas?.wedgeKm ?? 40, deg: gas?.wedgeDeg ?? 45, calm: gas?.calmKmh ?? 5, near: gas?.calmKm ?? 15 })}</p>
          </div>
        </div>
        {air && <BandsTable air={air} />}
        <p className="faint" style={{ fontSize: 12, marginTop: 24 }}>
          {tx("Sources: Copernicus Atmosphere Monitoring Service (contains modified CAMS information), read through Open-Meteo; NASA FIRMS; PHIVOLCS bulletins. Independent project. The official air quality index is published by <denr>DENR-EMB ↗</denr>, and vog advisories by <phivolcs>PHIVOLCS ↗</phivolcs>.", {}, {
            denr: (c) => <a href="https://air.emb.gov.ph" target="_blank" rel="noreferrer">{c}</a>,
            phivolcs: (c) => <a href="https://www.phivolcs.dost.gov.ph" target="_blank" rel="noreferrer">{c}</a>,
          })}
          {" "}<Link to="/methodology#air">{t("How it was checked →")}</Link>
        </p>
      </section>
    </div>
  );
}

function TownCard({ m, air, day, onDay, gas, gasDate, fire }: {
  m: Muni; air: AirModel | null; day: number; onDay: (i: number) => void; gas: Gas | null; gasDate: string; fire?: FireTown;
}) {
  const r = air ? airAt(air, m.lat, m.lon, day) : null;
  const wind = gas ? downwindOf(gas, m.id, gasDate) : [];
  return (
    <>
      <div className="eyebrow">{provinceOf(m)}{air ? ` · ${dayName(air, day, true)}` : ""}</div>
      <div className="replay-name">{m.name}</div>
      {air && r ? (
        <>
          <div className="fl-rating"><i style={{ background: AIR_TINT[r.cls] }} />{tx("PM2.5: <b>{pm} µg/m³</b>", { pm: r.mean })}
            <span className="faint"> · {AIR_CLASS[r.cls]}</span></div>
          <DayBars air={air} lat={m.lat} lon={m.lon} day={day} onDay={onDay} />
        </>
      ) : <p className="fl-forecast">{t("No air quality estimate for this town right now.")}</p>}
      {wind.map(([v, km]) => (
        <p key={v.slug} className="fl-forecast">{tx("<b>Downwind of {name}</b>, {km} km away: it is releasing {so2} tonnes of sulfur dioxide a day.", { name: v.name, km, so2: v.so2.toLocaleString() }, { b: (c) => <b style={{ color: GAS_COLOR }}>{c}</b> })}</p>
      ))}
      <p className="fl-forecast">
        {fire
          ? (fire.n === 1
            ? tx("<b>{n} fire detection</b> here in 7 days, {when}.", { n: fire.n, when: timeAgo(fire.latest) }, { b: (c) => <b style={{ color: FIRE_COLOR }}>{c}</b> })
            : tx("<b>{n} fire detections</b> here in 7 days, the latest {when}.", { n: fire.n, when: timeAgo(fire.latest) }, { b: (c) => <b style={{ color: FIRE_COLOR }}>{c}</b> }))
          : t("No fires detected here in the last 7 days.")}
      </p>
      <Link className="dz-link" to={`/place?muni=${m.id}`}>{t("Full hazard dossier →")}</Link>
    </>
  );
}

function ProvinceCard({ p, air, day, onDay, onTown }: { p: AirProvince; air: AirModel; day: number; onDay: (i: number) => void; onTown: (m: Muni) => void }) {
  // the towns sharing the haziest square, largest first
  const inWorst = p.towns.filter((m) => airAt(air, m.lat, m.lon, day)?.mean === p.mean).sort((a, b) => b.areaKm2 - a.areaKm2).slice(0, 4);
  return (
    <>
      <div className="eyebrow">{t("Air quality")} · {dayName(air, day, true)}</div>
      <div className="replay-name">{p.province}</div>
      <p className="fl-forecast">
        {tx("<b>Up to {pm} µg/m³ as a daily average</b> ({level}); the worst hour reaches {peak}.", { pm: p.mean, level: AIR_PHRASE[p.cls], peak: p.peak }, { b: (c) => <b style={{ color: AIR_TINT[p.cls] }}>{c}</b> })}
        {" "}{p.mean > air.who ? t("That is above the World Health Organization's guideline of {who} for a day.", { who: air.who }) : t("That is within the World Health Organization's guideline of {who} for a day.", { who: air.who })}
      </p>
      <DayBars air={air} lat={p.lat} lon={p.lon} day={day} onDay={onDay} />
      <p className="fl-forecast" style={{ marginBottom: 2 }}>{t("Towns in the haziest square:")}</p>
      <ul className="fl-towns">
        {inWorst.map((m) => (
          <li key={m.id}><button onClick={() => onTown(m)}><i style={{ background: AIR_TINT[p.cls] }} /><span>{m.name}</span><span className="mono faint">{p.mean}</span></button></li>
        ))}
      </ul>
    </>
  );
}

function VolcanoCard({ v, gas, date, munis, onTown }: { v: GasVolcano; gas: Gas; date: string; munis: Map<number, Muni> | null; onTown: (m: Muni) => void }) {
  const g = v.days.find((x) => x.date === date) ?? v.days[0];
  const towns = g.towns.map(([id, km]) => ({ m: munis?.get(id), km })).filter((x): x is { m: Muni; km: number } => !!x.m);
  const ratio = v.typical > 0 ? v.so2 / v.typical : 1;
  const vog = v.vogWatch?.find((x) => x.date === g.date);
  return (
    <>
      <div className="eyebrow">{t("Volcanic gas")} · {weekday(g.date)}</div>
      <div className="replay-name">{v.name}</div>
      <p className="fl-forecast">
        {tx("<b>{so2} tonnes of sulfur dioxide a day</b>, measured {date}.", { so2: v.so2.toLocaleString(), date: fmtDate(v.so2Date) }, { b: (c) => <b style={{ color: GAS_COLOR }}>{c}</b> })}
        {" "}{ratio >= 1.5 ? t("About {x} times its usual {typical}.", { x: times(ratio), typical: v.typical.toLocaleString() })
          : ratio <= 0.67 ? t("Below its usual {typical}.", { typical: v.typical.toLocaleString() })
            : t("Close to its usual {typical}.", { typical: v.typical.toLocaleString() })}
      </p>
      <p className="fl-forecast">
        {g.calm
          ? t("The wind is under {calm} km/h, too weak to carry the gas one way. It may linger within {km} km of the volcano.", { calm: gas.calmKmh, km: gas.calmKm })
          : tx("Wind {height} is carrying it <b>toward the {direction}</b> at {speed} km/h.", { height: windHeight(v.windLevel), direction: compass(g.towardName), speed: Math.round(g.speed) })}
        {v.observedDrift.length > 0 && <>{" "}{t("PHIVOLCS last saw the plume drift {direction}.", { direction: v.observedDrift.map(compass).join(", ") })}</>}
      </p>
      {vog && (
        <p className="fl-forecast">
          {v.vogReported ? tx("<b>Vog was reported</b> in the latest bulletin.", {}, { b: (c) => <b style={{ color: GAS_COLOR }}>{c}</b> })
            : vog.favourable ? tx("<b>Conditions favour vog</b>: a lot of gas and calm air. Vog was noted on about 3 in 10 days like this.", {}, { b: (c) => <b style={{ color: GAS_COLOR }}>{c}</b> })
              : v.so2 < gas.vogFlux ? t("Vog is unlikely: almost every vog day on record came with gas at {flux} tonnes a day or more.", { flux: gas.vogFlux.toLocaleString() })
                : t("Vog is less likely: the wind is strong enough to clear the gas away.")}
        </p>
      )}
      {towns.length > 0 ? (
        <>
          <p className="fl-forecast" style={{ marginBottom: 2 }}>{g.calm ? t("Towns within {km} km:", { km: gas.calmKm }) : t("Towns downwind, within {km} km:", { km: gas.wedgeKm })}</p>
          <ul className="fl-towns">
            {towns.slice(0, 5).map(({ m, km }) => (
              <li key={m.id}><button onClick={() => onTown(m)}><i style={{ background: GAS_COLOR }} /><span>{m.name}<small className="faint"> · {provinceOf(m)}</small></span><span className="mono faint">{km} km</span></button></li>
            ))}
          </ul>
          {towns.length > 5 && <p className="faint" style={{ fontSize: 11, margin: "4px 0 0" }}>{t("and {n} more", { n: towns.length - 5 })}</p>}
        </>
      ) : <p className="fl-forecast">{t("No town lies downwind within {km} km: the gas is heading out to sea.", { km: gas.wedgeKm })}</p>}
      <Link className="dz-link" to={`/volcano/${v.slug}`}>{t("{name} Volcano →", { name: v.name })}</Link>
    </>
  );
}

/* Bulletins that noted vog at Taal, month by month, over the whole record. */
function VogMonths({ h }: { h: AirBacktest["vogHistory"] }) {
  const [ref, { width }] = useSize<HTMLDivElement>();
  const months = useMemo(() => {
    const by = new Map(h.byMonth);
    const out: { key: string; n: number }[] = [];
    const [y0, m0] = h.from.slice(0, 7).split("-").map(Number), [y1, m1] = h.lastVog.slice(0, 7).split("-").map(Number);
    for (let y = y0, m = m0; y < y1 || (y === y1 && m <= m1); m === 12 ? (y++, m = 1) : m++) {
      const key = `${y}-${String(m).padStart(2, "0")}`;
      out.push({ key, n: by.get(key) ?? 0 });
    }
    return out;
  }, [h]);
  const H = 130, max = Math.max(1, ...months.map((m) => m.n)), w = Math.max(width - 36, 100), bw = w / months.length;
  const label = (key: string) => new Date(`${key}-15T12:00:00Z`).toLocaleDateString("en-GB", { month: "short", year: "numeric" });
  return (
    <div ref={ref}>
      <div className="eyebrow">{t("Taal bulletins that noted vog, by month")}</div>
      {width > 0 && (
        <svg width={w} height={H + 22} style={{ display: "block", marginTop: 10, overflow: "visible" }}>
          {months.map((m, i) => (
            <g key={m.key} transform={`translate(${i * bw},0)`}>
              <rect x={0.5} width={Math.max(bw - 1, 1)} y={0} height={H} fill="transparent" tabIndex={0}
                data-tip-head={label(m.key)} data-tip={m.n === 1 ? t("{n} bulletin noted vog.", { n: m.n }) : t("{n} bulletins noted vog.", { n: m.n })} />
              <rect x={0.5} width={Math.max(bw - 1.5, 1)} y={H - (m.n / max) * H} height={(m.n / max) * H} rx={1.5} fill={GAS_COLOR} pointerEvents="none" />
              {m.key.endsWith("-01") && <text x={0} y={H + 16} textAnchor="start" className="axis-text">{m.key.slice(0, 4)}</text>}
            </g>
          ))}
          <line x1={0} x2={w} y1={H + 0.5} y2={H + 0.5} stroke="var(--hairline)" />
        </svg>
      )}
      <p className="faint" style={{ fontSize: 11, margin: "8px 0 0" }}>{t("The bulletins have not mentioned vog since {date}; that may reflect how they are written as well as the volcano.", { date: fmtDate(h.lastVog) })}</p>
    </div>
  );
}

function FireDays({ days }: { days: [string, number][] }) {
  const [ref, { width }] = useSize<HTMLDivElement>();
  const H = 110, max = Math.max(1, ...days.map(([, n]) => n)), w = Math.max(Math.min(width - 36, 620), 100), bw = w / Math.max(1, days.length);
  return (
    <div ref={ref}>
      <div className="eyebrow">{t("Fire detections per day")}</div>
      {width > 0 && (
        <svg width={w} height={H + 38} style={{ display: "block", marginTop: 10, overflow: "visible" }}>
          {days.map(([iso, n], i) => (
            <g key={iso} transform={`translate(${i * bw},16)`}>
              <rect x={2} width={Math.max(bw - 4, 1)} y={-16} height={H + 16} fill="transparent" tabIndex={0}
                data-tip-head={weekday(iso)} data-tip={n === 1 ? t("{n} detection.", { n }) : t("{n} detections.", { n: n.toLocaleString() })} />
              <rect x={2} width={Math.max(bw - 4, 1)} y={H - (n / max) * H} height={(n / max) * H} rx={2} fill={FIRE_COLOR} pointerEvents="none" />
              <text x={bw / 2} y={H - (n / max) * H - 5} textAnchor="middle" className="axis-text" style={{ fill: "var(--ink-2)" }}>{n}</text>
              <text x={bw / 2} y={H + 16} textAnchor="middle" className="axis-text">{weekday(iso).split(" ").slice(0, 2).join(" ")}</text>
            </g>
          ))}
        </svg>
      )}
      <p className="faint" style={{ fontSize: 11, margin: "8px 0 0" }}>{t("The first and last days are partial: the files cover the last 7 days to the hour.")}</p>
    </div>
  );
}

function FireProvinces({ towns }: { towns: FireTown[] }) {
  const rows = useMemo(() => {
    const by = new Map<string, { n: number; n24: number; towns: number; top: FireTown }>();
    for (const f of towns) {
      const k = provinceOf(f.muni), o = by.get(k) ?? { n: 0, n24: 0, towns: 0, top: f };
      o.n += f.n; o.n24 += f.n24; o.towns++; if (f.n > o.top.n) o.top = f;
      by.set(k, o);
    }
    return [...by].map(([province, o]) => ({ province, ...o })).sort((a, b) => b.n - a.n).slice(0, 10);
  }, [towns]);
  if (!rows.length) return null;
  return (
    <div className="card" style={{ padding: 6, overflowX: "auto", marginTop: 16 }}>
      <table className="data-table">
        <thead><tr><th>{t("Province")}</th><th>{t("Detections, 7 days")}</th><th>{t("Last 24 hours")}</th><th>{t("Towns")}</th><th>{t("Most in")}</th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.province}><td>{r.province}</td><td className="tabular">{r.n}</td><td className="tabular">{r.n24}</td><td className="tabular">{r.towns}</td><td>{r.top.muni.name}</td></tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* DENR's own bands for PM2.5, with its advice for each, and how the map draws them. */
function BandsTable({ air }: { air: AirModel }) {
  const e = air.denr;
  const ranges = [`0 – ${e[0]}`, `${e[0]}.1 – ${e[1]}`, `${e[1]}.1 – ${e[2]}`, `${e[2]}.1 – ${e[3]}`, `${e[3]}.1 – ${e[4]}`, `> ${e[4]}`];
  const advice = [
    t("No caution needed."),
    t("No caution needed."),
    t("People with asthma or other lung disease should limit outdoor exertion."),
    t("People with heart or lung disease should stay indoors and rest. Others should avoid heavy traffic areas and put off trips that can wait."),
    t("Everyone should limit outdoor exertion. People with heart or lung disease should stay indoors and rest."),
    t("Everyone should stay indoors with windows and doors closed, unless heat makes that unsafe."),
  ];
  return (
    <>
      <h3 style={{ marginTop: 26 }}>{t("DENR's air quality bands for PM2.5")}</h3>
      <p className="section-note">{t("The 24-hour average, in micrograms per cubic metre, with the advice DENR gives for each band (Administrative Order 2020-14). The map also marks 10 and 15: the World Health Organization's guideline for a day is {who}.", { who: air.who })}</p>
      <div className="card" style={{ padding: 6, overflowX: "auto" }}>
        <table className="data-table air-bands">
          <thead><tr><th>{t("Band")}</th><th>PM2.5</th><th>{t("DENR's advice")}</th></tr></thead>
          <tbody>
            {AIR_CLASS.map((name, i) => (
              <tr key={name}><td><i className="air-chip" style={{ background: AIR_TINT[i] }} />{name}</td><td className="tabular mono">{ranges[i]}</td><td>{advice[i]}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="faint" style={{ fontSize: 11, marginTop: 8 }}>
        {t("On the map, haze fills in from 10 µg/m³ and strokes are added from {usg}, where the unhealthy bands begin.", { usg: e[1] })}
        <span className="fl-ramp" aria-hidden style={{ marginLeft: 8 }}>{AIR_FILL.map((c) => <i key={c} style={{ background: c }} />)}</span>
        <span className="fl-ramp rain" aria-hidden style={{ marginLeft: 6 }}>{AIR_HATCH.map((c) => <i key={c} style={{ ["--c" as string]: c }} />)}</span>
        <i className="air-dot" aria-hidden style={{ background: VOLCANIC_HEAT, marginLeft: 8 }} /> {t("volcanic heat")}
      </p>
    </>
  );
}
