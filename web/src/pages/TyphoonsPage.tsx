import { scaleBand, scaleLinear } from "d3-scale";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Hud } from "../components/Hud";
import { useFocusMemory } from "../lib/navMemory";
import { EMBER } from "../lib/data";
import { fmtPct } from "../lib/format";
import type { Storm, TyphoonSummary, TyphoonTracks as Tracks } from "../lib/hazards";
import { CAT_LABEL, ktToKmh, loadTyphoonSummary, loadTyphoonTracks, stormLabel, stormPassesNear } from "../lib/hazards";
import { useSize } from "../lib/useSize";
import { MapStage, type MapApi } from "../three/MapStage";
import { PlaceRing } from "../three/PlaceRing";
import { BackToPlace } from "../components/BackToPlace";
import { ActiveStorms, TyphoonTracks, windColor, type ReplayState, type TrackHover } from "../three/TyphoonTracks";
import PAGES from "../lib/pages.json";
import { t, tx } from "../lib/i18n";
import { ShareButton } from "../components/ShareButton";
import { viewUrl } from "../lib/share";

const ERAS = [
  { label: t("All"), s: [1980, 2100] as [number, number] },
  { label: t("1980s–90s"), s: [1980, 1999] as [number, number] },
  { label: t("2000s–10s"), s: [2000, 2019] as [number, number] },
  { label: t("Since 2020"), s: [2020, 2100] as [number, number] },
];
const STRENGTH = [{ label: t("All storms"), kt: 0 }, { label: t("Typhoons"), kt: 64 }, { label: t("Super typhoons"), kt: 130 }];
/* Replays cover the part of a track in and around the Philippine Area of
   Responsibility; most storms form far out in the Pacific and recurve toward
   Japan or China, well off the map. */
const WINDOW = { w: 112, e: 137, s: 2, n: 26 };
function clipToWindow(s: Storm): Storm {
  const inside = (la: number, lo: number) => la >= WINDOW.s && la <= WINDOW.n && lo >= WINDOW.w && lo <= WINDOW.e;
  const ins = s.lat.map((la, i) => inside(la, s.lon[i]));
  const first = ins.indexOf(true), last = ins.lastIndexOf(true);
  if (first < 0) return s; // never came near: replay it all
  const at = (i: number, j: number, f: number) => {
    const wi = s.w[i], wj = s.w[j];
    return { lat: s.lat[i] + (s.lat[j] - s.lat[i]) * f, lon: s.lon[i] + (s.lon[j] - s.lon[i]) * f,
             t: s.t[i] + (s.t[j] - s.t[i]) * f, w: wi == null || wj == null ? (wi ?? wj) : wi + (wj - wi) * f };
  };
  // where the segment from an outside point (i) to an inside point (j) crosses the window edge
  const edge = (i: number, j: number) => {
    let lo = 0, hi = 1;
    for (let k = 0; k < 24; k++) { const m = (lo + hi) / 2, p = at(i, j, m); if (inside(p.lat, p.lon)) hi = m; else lo = m; }
    return at(i, j, hi);
  };
  const pts = [
    ...(first > 0 ? [edge(first - 1, first)] : []),
    ...s.lat.slice(first, last + 1).map((_, k) => at(first + k, first + k, 0)),
    ...(last < s.lat.length - 1 ? [edge(last + 1, last)] : []),
  ];
  return { ...s, lat: pts.map((p) => p.lat), lon: pts.map((p) => p.lon), t: pts.map((p) => p.t), w: pts.map((p) => p.w) };
}

const MONTHS = [t("Jan"), t("Feb"), t("Mar"), t("Apr"), t("May"), t("Jun"), t("Jul"), t("Aug"), t("Sep"), t("Oct"), t("Nov"), t("Dec")];

export function TyphoonsPage() {
  const [tracks, setTracks] = useState<Tracks | null>(null);
  const [sum, setSum] = useState<TyphoonSummary | null>(null);
  // recent seasons by default; a place from the area lookup shows its whole record
  const [era, setEra] = useState(() => (new URLSearchParams(window.location.search).has("near") ? 0 : 3));
  // super typhoons by default; a place from the area lookup shows every storm that passed it
  const [strength, setStrength] = useState(() => (new URLSearchParams(window.location.search).has("near") ? 0 : 2));
  const [selected, setSelected] = useState<Storm | null>(null);
  const [replayKey, setReplayKey] = useState(0);
  const map = useRef<MapApi>(null);
  const canvasBox = useRef<HTMLDivElement>(null);
  const replay = useRef<ReplayState>({ name: "", time: "", wind: null, progress: 0 }).current;
  const [params] = useSearchParams();

  useEffect(() => {
    document.title = t(PAGES.typhoons.title);
    window.scrollTo(0, 0);
    loadTyphoonTracks().then(setTracks);
    loadTyphoonSummary().then(setSum);
  }, []);

  // /typhoons?near=lat,lon&name=X (from the area lookup): only storms that passed near X, framed on X
  const nearParam = params.get("near"), nearName = params.get("name");
  const place = useMemo(() => {
    if (!nearParam) return null;
    const [lat, lon] = nearParam.split(",").map(Number);
    return Number.isFinite(lat) && Number.isFinite(lon) ? { lat, lon, name: nearName || t("this place") } : null;
  }, [nearParam, nearName]);
  const radiusKm = sum?.radiusKm ?? 100;
  const nearPasses = useMemo(() => (place && tracks ? stormPassesNear(tracks.storms, place.lat, place.lon, radiusKm) : null), [place, tracks, radiusKm]);
  const nearStorms = useMemo(() => nearPasses?.map((p) => p.storm) ?? null, [nearPasses]);

  // the replay list follows the era and strength filters: latest matching storms, then notable ones
  const matching = useMemo(() => (tracks?.storms ?? []).filter((s) => s.season >= ERAS[era].s[0] && s.season <= ERAS[era].s[1]
    && (s.maxWind ?? 0) >= Math.max(STRENGTH[strength].kt, 34)), [tracks, era, strength]);
  const notable = useMemo(() => matching.filter((s) => s.notable).sort((a, b) => (b.maxWind ?? 0) - (a.maxWind ?? 0)), [matching]);
  const latest = useMemo(() => [...matching].sort((a, b) => b.start.localeCompare(a.start)).slice(0, 4), [matching]);
  const replayList = useMemo(() => {
    if (nearPasses && place) {
      return [...nearPasses].sort((a, b) => b.wind - a.wind || b.storm.start.localeCompare(a.storm.start)).map((p) => p.storm).slice(0, 9);
    }
    const strongest = [...matching].sort((a, b) => (b.maxWind ?? 0) - (a.maxWind ?? 0));
    return [...new Map([...latest, ...notable, ...strongest].map((x) => [x.id, x])).values()].slice(0, 9);
  }, [nearPasses, place, matching, latest, notable]);
  const shown = useMemo(() => (nearStorms ?? tracks?.storms ?? []).filter((s) => s.season >= ERAS[era].s[0] && s.season <= ERAS[era].s[1] && (s.maxWind ?? 0) >= STRENGTH[strength].kt).length, [tracks, nearStorms, era, strength]);

  // deep link: /typhoons?storm=<IBTrACS id> replays that storm
  useEffect(() => {
    const id = params.get("storm");
    if (!id || !tracks) return;
    const s = tracks.storms.find((x) => x.id === id);
    if (s) window.setTimeout(() => pick(s), 1800);
  }, [tracks]); // eslint-disable-line react-hooks/exhaustive-deps

  // deep link: /typhoons?active=<GDACS id> flies to a live storm (from the home page)
  const activeId = params.get("active");
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!activeId || !sum || !ready) return;
    const a = sum.active.find((x) => String(x.id) === activeId);
    if (a) map.current?.flyTo(a.lon, a.lat, 900, { tiltDeg: 30, azimuthDeg: 15, seconds: 1.8 });
  }, [activeId, sum, ready]);
  useFocusMemory("storm", activeId);

  // Screen area not covered by the panel, the replay readout and the legend.
  const freeArea = () => {
    const box = canvasBox.current?.getBoundingClientRect();
    const panel = document.querySelector(".ty-panel")?.getBoundingClientRect();
    if (!box) return { left: 40, right: 40, top: 110, bottom: 210 };
    if (window.innerWidth <= 720) return { left: 18, right: 18, top: 70, bottom: 150 }; // map on top, readout over its lower edge
    if (window.innerWidth < 980) return { left: 24, right: 24, top: 90, bottom: panel ? Math.max(40, box.bottom - panel.top + 16) : 40 };
    return { left: panel ? panel.right - box.left + 32 : 40, right: 48, top: 110, bottom: 210 };
  };

  const fitPlace = () => {
    if (!place) return;
    const R = 450, dLat = R / 110.6, dLon = R / (111.3 * Math.cos((place.lat * Math.PI) / 180));
    map.current?.fitPoints([[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => ({ lat: place.lat + a * dLat, lon: place.lon + b * dLon })),
      { tiltDeg: 30, azimuthDeg: 12, seconds: 1.8, padding: freeArea() });
  };
  useEffect(() => { if (place && ready) fitPlace(); }, [place, ready]); // eslint-disable-line react-hooks/exhaustive-deps
  // closing a replay goes back to the overview (or to the place, when there is one)
  const closeReplay = () => {
    setSelected(null);
    if (place) fitPlace(); else map.current?.home(1.4);
  };

  // hover card for a track: stays briefly after the pointer leaves the line so its Replay button can be reached
  const [hover, setHover] = useState<TrackHover | null>(null);
  const hoverTimer = useRef<number | undefined>(undefined);
  const overCard = useRef(false);
  const onTrackHover = useCallback((h: TrackHover | null) => {
    window.clearTimeout(hoverTimer.current);
    if (h) setHover(h);
    else hoverTimer.current = window.setTimeout(() => { if (!overCard.current) setHover(null); }, 450);
  }, []);

  /** Mouse: beside the cursor. Touch: centred on the finger, above the tap if there is room under the
      header bar, otherwise below it, so the card never hides the line that was tapped. */
  const cardSpot = (h: TrackHover, box: HTMLDivElement | null) => {
    const W = box?.clientWidth ?? 9999;
    const bar = document.querySelector(".topbar")?.getBoundingClientRect().bottom ?? 0;
    const minTop = Math.max(8, bar - (box?.getBoundingClientRect().top ?? 0) + 8);
    if (!h.touch) return { left: Math.min(h.x + 16, W - 250), top: Math.max(h.y - 86, minTop) };
    const cardW = 234, cardH = 128;
    const above = h.y - cardH - 16;
    return { left: Math.max(8, Math.min(h.x - cardW / 2, W - cardW - 8)), top: above >= minTop ? above : h.y + 20 };
  };

  const pick = (s: Storm) => {
    const clip = clipToWindow(s);
    setSelected(clip);
    setReplayKey((k) => k + 1);
    map.current?.fitPoints(clip.lat.map((lat, i) => ({ lat, lon: clip.lon[i] })), { tiltDeg: 30, azimuthDeg: 12, seconds: 1.8, padding: freeArea() });
  };

  return (
    <div className="vpage typhoons">
      <section className="vhero">
        <div className="vhero-canvas" ref={canvasBox}>
          <MapStage ref={map} fixed={false} onReady={() => setReady(true)}>
            {tracks && (
              <TyphoonTracks key={replayKey} storms={nearStorms ?? tracks.storms} seasons={ERAS[era].s} minWind={STRENGTH[strength].kt}
                selected={selected} replay={replay} onHover={onTrackHover} onPick={(st) => { setHover(null); pick(st); }} opacity={selected ? 0.22 : activeId && sum?.active.some((a) => String(a.id) === activeId) ? 0.18 : 0.75} />
            )}
            {sum && <ActiveStorms storms={sum.active} focused={activeId ? `t:${activeId}` : null} />}
            {place && <PlaceRing lat={place.lat} lon={place.lon} radiusKm={radiusKm} />}
          </MapStage>
          {hover && (
            <div className="track-card glass" role="dialog" aria-label={`${stormLabel(hover.storm)}, ${hover.storm.season}`}
              style={cardSpot(hover, canvasBox.current)}
              onPointerEnter={(e) => { if (e.pointerType === "touch") return; overCard.current = true; window.clearTimeout(hoverTimer.current); }}
              onPointerLeave={(e) => { if (e.pointerType === "touch") return; overCard.current = false; onTrackHover(null); }}>
              <div className="eyebrow">{hover.storm.season}</div>
              <b>{stormLabel(hover.storm)}</b>
              <span className="faint">{CAT_LABEL[hover.storm.cat]}{hover.storm.maxWind ? ` · ${t("peak {speed} km/h", { speed: ktToKmh(hover.storm.maxWind) })}` : ""}</span>
              <button className="btn" onClick={() => { const st = hover.storm; setHover(null); overCard.current = false; pick(st); }}>{t("▶ Replay")}</button>
            </div>
          )}
        </div>
        <div className="vhero-shade" />
        <Hud label={`TROPICAL CYCLONES · IBTrACS ${sum?.years ?? ""} · ${shown.toLocaleString()} TRACKS`} />

        <aside className="ty-panel glass fade-in">
          <div className="eyebrow">{t("Typhoons · Philippine area of responsibility")}</div>
          <h1 className="ty-title">{t("Typhoons")}</h1>
          {sum && (
            <div className="hz-stats" style={{ marginTop: 4 }}>
              <div><b className="tabular">{(sum.annual.storms.reduce((a, b) => a + b, 0) / sum.annual.storms.length).toFixed(0)}</b><span>{t("storms enter per year")}</span></div>
              <div><b className="tabular">{(sum.annual.typhoons.reduce((a, b) => a + b, 0) / sum.annual.typhoons.length).toFixed(0)}</b><span>{t("reach typhoon strength")}</span></div>
            </div>
          )}
          <div className={`hz-alert ${sum?.active.length ? "" : "calm"}`} style={{ cursor: "default" }}>
            <span className="mono">{sum?.active.length ? t("Active now") : t("No active storm")}</span>
            {sum?.active.length ? sum.active.map((a) => <b key={a.id}>{a.name}{a.severity ? ` · ${a.severity}` : ""}</b>)
              : <span>{t("Checked against GDACS every 3 hours. Live warnings: PAGASA.")}</span>}
          </div>

          {place && nearPasses && (
            <div className="near-box">
              <BackToPlace from={params.get("from")} name={place.name} />
              <div className="eyebrow">{nearName ? t("Near {name}", { name: nearName }) : t("Near this place")}</div>
              <p>{tx("<b>{n}</b> storms passed within {km} km since 1980, {typhoons} of them at typhoon strength there. Only these are shown.",
                { n: nearPasses.length, km: radiusKm, typhoons: nearPasses.filter((p) => p.wind >= 64).length })}</p>
              <Link to="/typhoons" className="dz-link">{t("Show every track →")}</Link>
            </div>
          )}

          <div className="eyebrow" style={{ marginTop: 14 }}>{t("Era")}</div>
          <div className="seg" style={{ marginTop: 6 }}>{ERAS.map((e, i) => <button key={e.label} className={era === i ? "on" : ""} onClick={() => setEra(i)}>{e.label}</button>)}</div>
          <div className="eyebrow" style={{ marginTop: 12 }}>{t("Strength")}</div>
          <div className="seg" style={{ marginTop: 6 }}>{STRENGTH.map((e, i) => <button key={e.label} className={strength === i ? "on" : ""} onClick={() => setStrength(i)}>{e.label}</button>)}</div>

          <div className="eyebrow" style={{ marginTop: 16 }}>{place && nearPasses ? (nearName ? t("Replay a storm that passed {name}", { name: nearName }) : t("Replay a storm that passed this place")) : t("Replay a storm")}</div>
          <ul className="qlist">
            {replayList.map((s) => (
              <li key={s.id}>
                <button className={`qrow ${selected?.id === s.id ? "on" : ""}`} onClick={() => pick(s)}>
                  <b className="tabular" style={{ color: "var(--ink-1)" }}>{s.season}</b>
                  <span>{stormLabel(s)}</span>
                  <span className="mono faint"><i className="cat-dot" style={{ background: windColor(s.maxWind) }} />{s.maxWind ? `${ktToKmh(s.maxWind)} km/h` : ""}</span>
                </button>
              </li>
            ))}
          </ul>
        </aside>

        {selected && <ReplayReadout state={replay} storm={selected} onReplay={() => pick(selected)} onClose={closeReplay} />}

        <div className="ty-legend glass">
          <div className="eyebrow" style={{ marginBottom: 8 }}>{t("Track colour · 1-min sustained wind")}</div>
          <div className="legend-ramp">
            {[[t("Depression"), null], [t("Storm"), 40], [t("Typhoon"), 80], [t("Strong typhoon"), 110], [t("Super typhoon"), 140]].map(([l, w]) => (
              <span key={String(l)}><i style={{ background: windColor(w as number | null) }} />{l as string}</span>
            ))}
          </div>
        </div>
      </section>

      {sum && (
        <>
          <section className="page-section">
            <div className="section-head"><div><div className="eyebrow">{t("Climatology")}</div><h2>{t("When and how often typhoons come")}</h2>
              <p>{t("Storms entering the Philippine area of responsibility, {years}. Source: IBTrACS (NOAA NCEI).", { years: sum.years })}</p></div></div>
            <div className="two-charts">
              <div className="card" style={{ padding: 18 }}>
                <div className="eyebrow">{t("Storms per season · start month")}</div>
                <Bars labels={MONTHS} values={sum.monthly} color="var(--series-2)" />
              </div>
              <div className="card" style={{ padding: 18 }}>
                <div className="eyebrow">{t("Typhoons per year")}</div>
                <Bars labels={sum.annual.season.map(String)} values={sum.annual.typhoons} color={EMBER[3]} every={5} />
              </div>
            </div>
          </section>

          <section className="page-section">
            <div className="section-head"><div><div className="eyebrow">{t("Exposure")}</div><h2>{t("Places most often in a typhoon's path")}</h2>
              <p>{tx("Typhoons whose centre passed within {km} km at typhoon strength (≥ 118 km/h), {years}. Search any place on the <a>area lookup</a>.",
                { km: sum.radiusKm, years: sum.years },
                { a: (c) => <Link to="/place" style={{ borderBottom: "1px solid var(--hairline-strong)" }}>{c}</Link> })}</p></div></div>
            <ExposureTable cities={sum.cities} />
          </section>

          <section className="page-section">
            <div className="section-head"><div><div className="eyebrow">{t("How we tested this")}</div><h2>{t("Past typhoon exposure is a good guide")}</h2></div></div>
            <div className="method-grid">
              <div><p>
                {t("We counted typhoon passes for {places} places using only {train}, then checked against what happened in {test}. Places that were hit more often before kept being hit more often: rank correlation {spearman}. For a given year, the chance of a typhoon passing scored an AUC of {auc} and a Brier score of {brier} against {uniform} for a single national rate.", {
                  places: sum.backtest.places, train: sum.backtest.train, test: sum.backtest.test, spearman: sum.backtest.spearman.toFixed(2),
                  auc: sum.backtest.yearly_auc?.toFixed(2) ?? "", brier: sum.backtest.brier_place.toFixed(3), uniform: sum.backtest.brier_uniform.toFixed(3),
                })}
              </p></div>
              <div><p className="muted">
                {tx("This is why typhoon probabilities by place are published here, while earthquake probabilities by city are not: the same test failed for earthquakes. Storm surge, rainfall flooding and landslides from typhoons are covered in the area lookup. For warnings and wind signals, follow <a>PAGASA ↗</a>.",
                  {}, { a: (c) => <a href="https://www.pagasa.dost.gov.ph" target="_blank" rel="noreferrer">{c}</a> })}
              </p></div>
            </div>
          </section>
        </>
      )}
    </div>
  );
}

function ReplayReadout({ state, storm, onReplay, onClose }: { state: ReplayState; storm: Storm; onReplay: () => void; onClose: () => void }) {
  const timeEl = useRef<HTMLSpanElement>(null), w = useRef<HTMLSpanElement>(null), bar = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      if (timeEl.current && state.time) timeEl.current.textContent = state.time.replace("T", " ").slice(0, 16) + " UTC";
      if (w.current) w.current.textContent = state.wind != null ? `${ktToKmh(state.wind)} km/h · ${CAT_LABEL[state.wind >= 130 ? "STY" : state.wind >= 64 ? "TY" : state.wind >= 34 ? "TS" : "TD"]}` : "n/a";
      if (bar.current) bar.current.style.transform = `scaleX(${state.progress})`;
      raf = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [state]);
  return (
    <div className="replay glass">
      <div className="replay-head">
        <div>
          <div className="eyebrow">{t("Replay · {season}", { season: storm.season })}</div>
          <div className="replay-name">{stormLabel(storm)}</div>
        </div>
        <div className="replay-btns">
          <ShareButton kind="typhoon" compact up get={() => ({ title: document.title, url: viewUrl("/typhoons", { storm: storm.id }),
            text: t("{storm} ({season}): replay its track across the Philippines.", { storm: stormLabel(storm), season: storm.season }) })} />
          <button className="btn" onClick={onReplay}>{t("↻ Replay")}</button>
          <button className="btn" onClick={onClose} aria-label={t("Close")}>×</button>
        </div>
      </div>
      <div className="replay-row mono"><span ref={timeEl} /><span ref={w} /></div>
      <div className="replay-bar"><div ref={bar} /></div>
      <div className="faint" style={{ fontSize: 11, marginTop: 6 }}>
        {t("Peak {wind}", { wind: storm.maxWind ? `${ktToKmh(storm.maxWind)} km/h` : "n/a" })}{storm.minPres ? ` · ${storm.minPres} hPa` : ""} · {CAT_LABEL[storm.cat]}
      </div>
    </div>
  );
}

function Bars({ labels, values, color, every = 1 }: { labels: string[]; values: number[]; color: string; every?: number }) {
  const [ref, { width }] = useSize<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const h = 220, ml = 34, mb = 24, mt = 10;
  const x = scaleBand<number>().domain(values.map((_, i) => i)).range([ml, Math.max(width - 6, ml + 10)]).paddingInner(0.2);
  const y = scaleLinear().domain([0, Math.max(...values, 1) * 1.1]).range([h - mb, mt]).nice();
  return (
    <div ref={ref} style={{ position: "relative", marginTop: 10 }}>
      {width > 0 && (
        <svg width={width} height={h} role="img">
          {y.ticks(4).map((t) => <g key={t}><line x1={ml} x2={width - 6} y1={y(t)} y2={y(t)} stroke="var(--grid)" /><text x={ml - 6} y={y(t)} dy="0.32em" textAnchor="end" className="axis-text">{t}</text></g>)}
          {values.map((v, i) => {
            const bw = Math.min(24, x.bandwidth()), left = (x(i) ?? 0) + (x.bandwidth() - bw) / 2, top = y(v), base = y(0), r = Math.min(3, bw / 2, base - top);
            return <path key={i} fill={color} opacity={hover == null || hover === i ? 1 : 0.55} onPointerEnter={() => setHover(i)} onPointerLeave={() => setHover(null)}
              d={`M${left},${base} V${top + r} Q${left},${top} ${left + r},${top} H${left + bw - r} Q${left + bw},${top} ${left + bw},${top + r} V${base} Z`} />;
          })}
          <line x1={ml} x2={width - 6} y1={y(0)} y2={y(0)} stroke="var(--axis)" />
          {labels.map((l, i) => (i % every === 0 ? <text key={i} x={(x(i) ?? 0) + x.bandwidth() / 2} y={h - 6} textAnchor="middle" className="axis-text">{l}</text> : null))}
        </svg>
      )}
      {hover != null && <div className="tooltip" style={{ top: 0, left: Math.min((x(hover) ?? 0) + 10, width - 120) }}><b className="tabular">{values[hover]}</b> · {labels[hover]}</div>}
    </div>
  );
}

function ExposureTable({ cities }: { cities: TyphoonSummary["cities"] }) {
  const [q, setQ] = useState("");
  const [limit, setLimit] = useState(20);
  const rows = useMemo(() => cities.filter((c) => c.name.toLowerCase().includes(q.trim().toLowerCase())).sort((a, b) => b.tyCount - a.tyCount), [cities, q]);
  return (
    <div>
      <input className="search" style={{ marginBottom: 12, width: "100%" }} placeholder={t("Search {n} cities…", { n: cities.length })} value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="card" style={{ padding: 6, overflowX: "auto" }}>
        <table className="data-table">
          <thead><tr><th>{t("City")}</th><th>{t("Typhoons within 100 km")}</th><th>{t("Per decade")}</th><th>{t("Chance in any year")}</th><th>{t("Strongest")}</th><th>{t("Peak month")}</th></tr></thead>
          <tbody>
            {rows.slice(0, limit).map((c) => (
              <tr key={`${c.name}-${c.lat}`}>
                <td>{c.name}</td><td className="tabular">{c.tyCount}</td><td className="tabular">{c.tyPerDecade.toFixed(1)}</td>
                <td className="tabular">{fmtPct(c.pYear)}</td><td>{c.strongest ?? "n/a"}</td><td>{c.peakMonth ? MONTHS[c.peakMonth - 1] : "n/a"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.length > limit && <button className="btn" style={{ marginTop: 12 }} onClick={() => setLimit((l) => l + 40)}>{t("Show more")}</button>}
    </div>
  );
}
