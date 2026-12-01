import { useFocusMemory } from "../lib/navMemory";
import { BackToPlace } from "../components/BackToPlace";
import type { QuakeHistory } from "../lib/hazards";
import { loadQuakeHistory, shakingAt } from "../lib/hazards";
import { scaleBand, scaleLinear, scaleLog } from "d3-scale";
import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import type { FaultCollection, QuakeCatalog, QuakeSummary } from "../lib/data";
import { DEPTH_RAMP, DEPTH_STOPS, loadFaults, loadQuakeCatalog, loadQuakeSummary } from "../lib/data";
import { fmtNum, fmtPct, timeAgo } from "../lib/format";
import { useSize } from "../lib/useSize";
import { Hud } from "../components/Hud";
import { QuakeScene, type QuakeTarget } from "../three/QuakeScene";
import type { Place } from "../lib/hazards";
import { loadPlaces } from "../lib/hazards";
import { EMBER } from "../lib/data";
import { FELT_MMI, MMI_EFFECT, MMI_LABEL, impactedPlaces, kmBetween, mmi, nearestPlaceFinder, roman } from "../lib/shaking";
import PAGES from "../lib/pages.json";
import { t, tx } from "../lib/i18n";
import { ShareButton } from "../components/ShareButton";
import { viewUrl, type Shareable } from "../lib/share";

/** peak: estimated intensity at the nearest mapped town (the strongest anyone felt) */
interface Candidate extends QuakeTarget { time: string; place: string; key: string; peak?: number }

/** III and IV (felt, harmless) share the pale tint of their rings on the map; V and up use the ember ramp. */
const FELT_TINT = "#b9c7d6";
/** dd/mm in Philippine time, with the year when it is not this year */
const listDate = (iso: string) => {
  const [d, m, y] = new Date(iso).toLocaleDateString("en-GB", { timeZone: "Asia/Manila" }).split("/");
  return `${d}/${m}${y !== String(new Date().getFullYear()) ? `/${y.slice(2)}` : ""}`;
};
const dayMonthYear = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Manila" });


const WINDOWS = [
  { label: t("7 days"), days: 7 },
  { label: t("30 days"), days: 30 },
  { label: t("1 year"), days: 365 },
  { label: t("Since 2018"), days: 1e5 },
];
const MAGS = [2.5, 3.5, 4.5, 5.5];

const fmtPht = (s: string) => s.replace(/^(\d{4})-(\d{2})-(\d{2}) /, (_, y, m, d) => `${d}/${m}/${y} `);

/** What a shared link to an earthquake says, and an address that reopens that earthquake. */
function shareQuake(c: Candidate, seq: string | null): Shareable {
  const mag = c.mag.toFixed(1);
  return {
    title: document.title,
    // an active sequence keeps its own short address; anything else is described in the link itself
    url: c.key === "linked" && seq ? undefined
      : viewUrl("/earthquakes", { lat: c.lat.toFixed(3), lon: c.lon.toFixed(3), depth: Math.round(c.depth), mag, time: c.time || null, where: c.place }),
    text: c.time
      ? t("M{mag} earthquake, {place}, {date}. See the estimated shaking and the towns that likely felt it.", { mag, place: c.place, date: dayMonthYear(c.time) })
      : t("M{mag} earthquake, {place}. See the estimated shaking and the towns that likely felt it.", { mag, place: c.place }),
  };
}

export function EarthquakesPage() {
  const [catalog, setCatalog] = useState<QuakeCatalog | null>(null);
  const [summary, setSummary] = useState<QuakeSummary | null>(null);
  const [faults, setFaults] = useState<FaultCollection | null>(null);
  const [win, setWin] = useState(1e5);
  const [minMag, setMinMag] = useState(3.5);
  const [showFaults, setShowFaults] = useState(true);
  const [xray, setXray] = useState(false);
  const [places, setPlaces] = useState<Place[]>([]);
  const [selKey, setSelKey] = useState<string | null>(null);
  const [feltOnly, setFeltOnly] = useState(true);
  const [params] = useSearchParams();

  // Which earthquakes anyone felt: the estimated intensity at the nearest mapped town (shaking is
  // strongest there). Worked out once for the whole catalog, in slices so the map never stalls.
  const finder = useMemo(() => (places.length ? nearestPlaceFinder(places) : null), [places]);
  const [feltData, setFeltData] = useState<{ flag: Uint8Array; peak: Float32Array } | null>(null);
  useEffect(() => {
    if (!catalog || !finder) return;
    const n = catalog.count, flag = new Uint8Array(n), peak = new Float32Array(n);
    let i = 0, timer = 0;
    const step = () => {
      for (const end = Math.min(n, i + 6000); i < end; i++) {
        peak[i] = mmi(catalog.mag[i], finder(catalog.lat[i], catalog.lon[i]).km, catalog.depth[i]);
        flag[i] = peak[i] >= FELT_MMI ? 1 : 0;
      }
      if (i < n) timer = window.setTimeout(step, 0); else setFeltData({ flag, peak });
    };
    timer = window.setTimeout(step, 0);
    return () => window.clearTimeout(timer);
  }, [catalog, finder]);
  const peakAt = (q: { lat: number; lon: number; depth: number; mag: number }) => (finder ? mmi(q.mag, finder(q.lat, q.lon).km, q.depth) : undefined);
  const linked = useMemo<Candidate | null>(() => {
    // /earthquakes?seq=<id>: an active aftershock sequence (from the home page)
    const seq = params.get("seq");
    if (seq) {
      const s = summary?.aftershock.live.find((x) => x.id === seq);
      return s ? { lat: s.lat, lon: s.lon, depth: s.depth, mag: s.mag, time: s.time,
                   place: s.near ? t("Near {place}", { place: `${s.near.name}${s.near.province ? `, ${s.near.province}` : ""}` }) : s.place, key: "linked" } : null;
    }
    const lat = Number(params.get("lat")), lon = Number(params.get("lon"));
    if (!params.has("lat") || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    // a shared link also carries when it happened and where (see shareQuake)
    return { lat, lon, depth: Number(params.get("depth") ?? 10), mag: Number(params.get("mag") ?? 4), time: params.get("time") ?? "",
             place: params.get("where") || t("Selected earthquake"), key: "linked" };
  }, [params, summary]);
  // back on the home map, zoom out from this sequence
  useFocusMemory("quake", params.get("seq"));

  // Candidates from the last 30 days (PHIVOLCS) + M6+ since 2018. With "felt only" on, the recent
  // list is the earthquakes people felt most (M3.5+); with it off, the largest M4.5+ wherever they were.
  const feltList = feltOnly && !!feltData;
  const candidates = useMemo<{ recent: Candidate[]; major: Candidate[] }>(() => {
    if (!catalog || !summary) return { recent: [], major: [] };
    const near = (lat: number, lon: number) => {
      const n = finder?.(lat, lon);
      return n?.place ? t("{km} km from {place}", { km: Math.round(n.km), place: `${n.place.name}${n.place.province ? `, ${n.place.province}` : ""}` }) : `${lat.toFixed(2)}°N ${lon.toFixed(2)}°E`;
    };
    const now = catalog.t[catalog.t.length - 1];
    const recent: Candidate[] = [];
    for (let i = catalog.count - 1; i >= 0 && now - catalog.t[i] <= 30; i--) {
      if (feltList ? catalog.mag[i] < 3.5 || !feltData!.flag[i] : catalog.mag[i] < 4.5) continue;
      const when = new Date(new Date(catalog.epoch).getTime() + catalog.t[i] * 86400e3).toISOString();
      recent.push({ lat: catalog.lat[i], lon: catalog.lon[i], depth: catalog.depth[i], mag: catalog.mag[i], time: when, place: near(catalog.lat[i], catalog.lon[i]), key: `r${i}`, peak: feltData?.peak[i] });
    }
    recent.sort(feltList ? (a, b) => Math.round(b.peak!) - Math.round(a.peak!) || b.mag - a.mag : (a, b) => b.mag - a.mag);
    const major = summary.significant.map((e, i) => ({ lat: e.lat, lon: e.lon, depth: e.depth, mag: e.mag, time: e.time, place: e.place, key: `m${i}`, peak: peakAt(e) }))
      .filter((c) => !feltList || c.peak == null || c.peak >= FELT_MMI);
    return { recent: recent.slice(0, 12), major: major.slice(0, 24) };
  }, [catalog, summary, finder, feltData, feltList]); // eslint-disable-line react-hooks/exhaustive-deps

  // /earthquakes?near=lat,lon&name=X (from the area lookup)
  const nearParam = params.get("near"), nearName = params.get("name");
  const place = useMemo(() => {
    if (!nearParam) return null;
    const [lat, lon] = nearParam.split(",").map(Number);
    // named: false when the address carried no name, so sentences use their own "this place" wording
    return Number.isFinite(lat) && Number.isFinite(lon) ? { lat, lon, name: nearName || t("this place"), named: !!nearName } : null;
  }, [nearParam, nearName]);
  const [history, setHistory] = useState<QuakeHistory | null>(null);
  useEffect(() => { if (place && !history) loadQuakeHistory().then(setHistory).catch(() => null); }, [place, history]);
  const felt = useMemo(() => (place && history ? shakingAt(history, place.lat, place.lon, 4.5).slice(0, 8) : []), [place, history]);
  const feltCands = useMemo<(Candidate & { atPlace: number })[]>(() => felt.map((f, i) => ({
    lat: f.lat, lon: f.lon, depth: f.depth, mag: f.mag, time: `${f.time}T00:00:00Z`, place: f.place.replace(/, Philippines$/, ""), key: `h${i}`, atPlace: f.mmi,
  })), [felt]);

  const exposure = (c: Candidate) => impactedPlaces(c, places, 5).reduce((s, x) => s + x.place.population, 0);
  // Open on what matters most: a recent quake that people felt strongly, else
  // the largest ongoing aftershock sequence, else the most impactful M6+.
  const defaultKey = useMemo(() => {
    if (!places.length) return candidates.major[0]?.key ?? null;
    const best = (cs: Candidate[]) => cs.map((c) => ({ c, e: exposure(c) })).sort((a, b) => b.e - a.e || b.c.mag - a.c.mag)[0];
    const r = best(candidates.recent);
    if (r && r.e > 0) return r.c.key;
    const live = [...(summary?.aftershock.live ?? [])].sort((a, b) => b.mag - a.mag)[0];
    if (live) {
      const m = candidates.major.find((c) => c.time.slice(0, 10) === live.time.slice(0, 10) && Math.abs(c.mag - live.mag) < 0.25);
      if (m) return m.key;
    }
    const m = best(candidates.major);
    return m && m.e > 0 ? m.c.key : r?.c.key ?? candidates.major[0]?.key ?? null;
  }, [candidates, places, summary]); // eslint-disable-line react-hooks/exhaustive-deps
  // ?seq=<id>: open on PHIVOLCS's solution for that mainshock (the one the page
  // uses everywhere else), falling back to the USGS location in the outlook
  const seqKey = useMemo(() => {
    const seq = params.get("seq");
    const s = seq ? summary?.aftershock.live.find((x) => x.id === seq) : null;
    if (!s) return null;
    return candidates.major.find((c) => c.time.slice(0, 10) === s.time.slice(0, 10) && Math.abs(c.mag - s.mag) < 0.25)?.key ?? null;
  }, [params, summary, candidates]);
  const all = useMemo(() => [...(linked ? [linked] : []), ...feltCands, ...candidates.recent, ...candidates.major], [linked, feltCands, candidates]);
  const selected = all.find((c) => c.key === (selKey ?? seqKey ?? (linked ? "linked" : feltCands[0]?.key ?? defaultKey))) ?? null;
  const focus: QuakeTarget | null = selected;
  const impacted = useMemo(() => (selected && places.length ? impactedPlaces(selected, places, FELT_MMI) : []), [selected, places]);
  // towns to name on the map: the largest among the hardest hit, kept apart so their labels do not pile up
  const towns = useMemo(() => {
    if (!selected || !impacted.length) return [];
    const top = Math.round(impacted[0].mmi);
    const byPeople = (a: (typeof impacted)[0], b: (typeof impacted)[0]) => b.place.population - a.place.population || b.mmi - a.mmi;
    // the largest town among the hardest hit comes first, then the largest in the next band down
    const pool = [...impacted.filter((x) => Math.round(x.mmi) === top).sort(byPeople).slice(0, 1),
      ...impacted.filter((x) => Math.round(x.mmi) >= Math.max(3, top - 1)).sort(byPeople)];
    const out: typeof impacted = [];
    const apart = Math.max(8, (impacted[Math.min(impacted.length - 1, 40)].km || 20) * 0.35);
    for (const x of pool) {
      if (out.length >= 10) break; // candidates; the map shows the first few that fit
      if (out.every((o) => kmBetween(o.place.lat, o.place.lon, x.place.lat, x.place.lon) > apart)) out.push(x);
    }
    return out.map((x) => ({ name: x.place.name, lat: x.place.lat, lon: x.place.lon, mmi: x.mmi }));
  }, [selected, impacted]);

  useEffect(() => {
    document.title = t(PAGES.earthquakes.title);
    window.scrollTo(0, 0);
    loadQuakeSummary().then(setSummary);
    loadQuakeCatalog().then(setCatalog);
    loadFaults().then(setFaults).catch(() => null);
    loadPlaces().then(setPlaces).catch(() => null);
  }, []);

  const shown = useMemo(() => {
    if (!catalog) return 0;
    const now = catalog.t[catalog.t.length - 1];
    let n = 0;
    for (let i = 0; i < catalog.count; i++) if (now - catalog.t[i] <= win && catalog.mag[i] >= minMag && (!feltList || feltData!.flag[i])) n++;
    return n;
  }, [catalog, win, minMag, feltList, feltData]);
  // how many the felt filter is hiding at the current window and magnitude
  const unfelt = useMemo(() => {
    if (!catalog || !feltData) return null;
    const now = catalog.t[catalog.t.length - 1];
    let all = 0, hidden = 0;
    for (let i = 0; i < catalog.count; i++) if (now - catalog.t[i] <= win && catalog.mag[i] >= minMag) { all++; if (!feltData.flag[i]) hidden++; }
    return { all, hidden };
  }, [catalog, win, minMag, feltData]);

  // this week's M4+ table, with the strongest shaking anyone is estimated to have felt
  const recentRows = (summary?.recent ?? []).map((e) => ({ e, peak: peakAt(e) })).filter((r) => !feltList || r.peak == null || r.peak >= FELT_MMI);
  // estimated intensity of the selected earthquake at the place carried over from the area lookup
  const mmiAtPlace = place && selected ? mmi(selected.mag, kmBetween(place.lat, place.lon, selected.lat, selected.lon), selected.depth) : null;

  return (
    <div className="vpage quakes">
      <section className="vhero">
        <div className="vhero-canvas">
          <QuakeScene focus={focus} catalog={catalog} faults={faults} live={summary?.aftershock.live ?? []}
            windowDays={win} minMag={minMag} showFaults={showFaults} xray={xray} place={place}
            felt={feltData?.flag ?? null} feltOnly={feltOnly} towns={towns} focusLabel={selected?.time ? dayMonthYear(selected.time) : undefined} />
        </div>
        <div className="vhero-shade" />
        <Hud label={`SEISMIC · PHIVOLCS CATALOG · ${shown.toLocaleString()} ${feltList ? "FELT EVENTS" : "EVENTS"} SHOWN`} />
        <aside className="impact glass fade-in">
          {place && (
            <div className="near-box" style={{ margin: "0 0 14px" }}>
              <BackToPlace from={params.get("from")} name={place.name} />
              <div className="eyebrow">{place.named ? t("Near {place}", { place: place.name }) : t("Near this place")}</div>
              {history ? (felt.length ? (
                <>
                  <p>{t("Strongest estimated shaking here since 1901. Pick one to see who else felt it.")}</p>
                  <ul className="qlist felt-list">
                    {feltCands.map((c) => (
                      <li key={c.key}>
                        <button className={`qrow ${selected?.key === c.key ? "on" : ""}`} onClick={() => setSelKey(c.key)}>
                          <b className="tabular">{c.time.slice(0, 4)}</b>
                          <span>M{c.mag.toFixed(1)} · {c.place}</span>
                          <span className="mono faint">{roman(c.atPlace)}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </>
              ) : <p>{place.named
                ? t("No earthquake since 1901 is estimated to have shaken {place} above intensity IV.", { place: place.name })
                : t("No earthquake since 1901 is estimated to have shaken this place above intensity IV.")}</p>) : <p>{t("Loading the record…")}</p>}
              <Link to="/earthquakes" className="dz-link">{t("All earthquakes →")}</Link>
            </div>
          )}
          <div className="eyebrow">{t("Earthquakes · potentially impacted areas")}</div>
          {selected ? (
            <>
              <div className="imp-head">
                <ShareButton kind="earthquake" compact className="imp-share" get={() => shareQuake(selected, params.get("seq"))} />
                <b className="imp-mag">M{selected.mag.toFixed(1)}</b>
                <div>
                  <div className="imp-place">{selected.place}</div>
                  <div className="faint mono" style={{ fontSize: 11 }}>{selected.time ? `${dayMonthYear(selected.time)} · ${timeAgo(selected.time)} · ` : ""}{t("depth {n} km", { n: Math.round(selected.depth) })}</div>
                </div>
              </div>
              {place && mmiAtPlace != null && (
                <p className="imp-at">{place.named
                  ? tx("Estimated at {place}: <b>intensity {level}</b> ({label})", { place: place.name, level: roman(mmiAtPlace), label: MMI_LABEL[Math.round(mmiAtPlace)] })
                  : tx("Estimated at this place: <b>intensity {level}</b> ({label})", { level: roman(mmiAtPlace), label: MMI_LABEL[Math.round(mmiAtPlace)] })}</p>
              )}
              <FeltLine q={selected} impacted={impacted} nearest={finder?.(selected.lat, selected.lon) ?? null} />
              <ImpactSummary impacted={impacted} />
              <ul className="imp-list">
                {impacted.slice(0, 6).map((x, i) => (
                  <li key={i}>
                    <i style={{ background: x.mmi >= 5 ? EMBER[Math.min(4, Math.round(x.mmi) - 5)] : FELT_TINT }}>{roman(x.mmi)}</i>
                    <span><b>{x.place.name}</b><span className="faint"> · {x.place.province || x.place.region} · {Math.round(x.km)} km</span></span>
                    <span className="mono faint">{x.place.population ? x.place.population.toLocaleString() : ""}</span>
                  </li>
                ))}
              </ul>
              <p className="imp-note">{t("Estimated from magnitude, depth and distance (Atkinson & Wald 2007) for {n} places of 1,000+ people.", { n: places.length.toLocaleString() })}{" "}
                {t("Local soil can amplify shaking; see PHIVOLCS intensity reports.")}</p>
            </>
          ) : <div className="faint" style={{ padding: "12px 0" }}>{t("Loading…")}</div>}
          <div className="eyebrow" style={{ marginTop: 12 }}>{feltList ? t("Last 30 days · most strongly felt") : t("Last 30 days · M4.5+")}</div>
          <QuakeList items={candidates.recent} sel={selected?.key} onPick={(k) => setSelKey(k)}
            empty={feltList ? t("No earthquake in the last 30 days is likely to have been felt.") : t("None")} />
          <div className="eyebrow" style={{ marginTop: 12 }}>{t("M6+ since 2018 · newest first")}</div>
          <QuakeList items={candidates.major.slice(0, 8)} sel={selected?.key} onPick={(k) => setSelKey(k)} />
        </aside>
        <div className="quake-controls glass fade-in">
          <div className="eyebrow">{t("Time window")}</div>
          <div className="seg">{WINDOWS.map((w) => <button key={w.label} className={win === w.days ? "on" : ""} onClick={() => setWin(w.days)}>{w.label}</button>)}</div>
          <div className="eyebrow" style={{ marginTop: 12 }}>{t("Minimum magnitude")}</div>
          <div className="seg">{MAGS.map((m) => <button key={m} className={minMag === m ? "on" : ""} onClick={() => setMinMag(m)}>M{m}+</button>)}</div>
          <div className="toggles">
            <label data-tip-head={t("Likely felt")} data-tip={t("Estimated shaking of intensity III (weak) or more in at least one town: enough to be noticed indoors. Earthquakes too small, too deep or too far offshore for that are hidden.")}>
              <input type="checkbox" checked={feltOnly} onChange={(e) => setFeltOnly(e.target.checked)} /> {t("Only earthquakes people likely felt")}
            </label>
            {unfelt && unfelt.hidden > 0 && (
              <p className="toggle-note">{feltOnly
                ? t("Hiding {hidden} of {all} that no town is likely to have felt.", { hidden: unfelt.hidden.toLocaleString(), all: unfelt.all.toLocaleString() })
                : t("Includes {hidden} of {all} that no town is likely to have felt.", { hidden: unfelt.hidden.toLocaleString(), all: unfelt.all.toLocaleString() })}</p>
            )}
            <label><input type="checkbox" checked={xray} onChange={(e) => setXray(e.target.checked)} /> {t("Depth view (see-through terrain)")}</label>
            <label><input type="checkbox" checked={showFaults} onChange={(e) => setShowFaults(e.target.checked)} /> {t("Active faults")}</label>
          </div>
          <div className="eyebrow" style={{ marginTop: 12 }}>{t("Depth")}</div>
          <div className="depth-legend">
            {DEPTH_RAMP.map((c, i) => (
              <span key={c}><i style={{ background: c }} />{i < DEPTH_RAMP.length - 1 ? `${DEPTH_STOPS[i]}–${DEPTH_STOPS[i + 1]}` : `${DEPTH_STOPS[i]}+`} km</span>
            ))}
            <span><i style={{ background: "var(--ember-5)" }} />{t("last 7 days")}</span>
          </div>
        </div>
      </section>

      {summary && (
        <>
          <section className="page-section">
            <div className="section-head">
              <div>
                <div className="eyebrow">{t("Aftershock outlook")}</div>
                <h2>{t("What could follow a large earthquake")}</h2>
                <p>
                  {t("Earthquakes cannot be predicted, but aftershocks follow well-established statistics.")}{" "}
                  {t("For every active sequence we estimate the chance of further shocks over the next 7 days, using a model fitted to {n} Philippine sequences since 2000.", { n: summary.aftershock.backtest.sequences })}
                </p>
              </div>
            </div>
            {summary.aftershock.live.length ? (
              <div className="outlook-grid">
                {summary.aftershock.live.map((s) => (
                  <div className="card outlook" key={s.id}>
                    <div className="eyebrow">{dayMonthYear(s.time)} · {timeAgo(s.time)}</div>
                    <div className="outlook-title"><b>M{s.mag.toFixed(1)}</b> {s.place}</div>
                    <div className="faint" style={{ fontSize: 12 }}>{t("Depth {n} km", { n: fmtNum(s.depth) })}</div>
                    <dl className="outlook-probs">
                      <div><dt>{t("M5 or larger in the next 7 days")}</dt><dd className="tabular">{fmtPct(s.next7.p_m5)}</dd></div>
                      <div><dt>{t("M6 or larger")}</dt><dd className="tabular">{fmtPct(s.next7.p_m6)}</dd></div>
                      <div><dt>{t("Larger than the mainshock")}</dt><dd className="tabular">{fmtPct(s.next7.p_larger)}</dd></div>
                      <div><dt>{t("Expected M4+ aftershocks")}</dt><dd className="tabular">{s.next7.expected_m4 < 1 ? "<1" : Math.round(s.next7.expected_m4)}</dd></div>
                    </dl>
                  </div>
                ))}
              </div>
            ) : (
              <div className="card" style={{ padding: 20 }}>{t("No active sequence right now. An outlook appears automatically after any M6+ earthquake.")}</div>
            )}
          </section>

          <section className="page-section">
            <div className="section-head">
              <div>
                <div className="eyebrow">{t("Last 7 days")}</div>
                <h2>{t("Recent M4+ earthquakes")}</h2>
                <p>{t("From PHIVOLCS. Times are Philippine Standard Time.")}
                  {feltList && summary.recent.length > recentRows.length ? ` ${t("{n} more that no town is likely to have felt are hidden; switch off the felt filter on the map to list them.", { n: summary.recent.length - recentRows.length })}` : ""}</p>
              </div>
            </div>
            <div className="card" style={{ padding: 6, overflowX: "auto" }}>
              <table className="data-table">
                <thead><tr><th>{t("Time (PHT)")}</th><th>{t("Magnitude")}</th><th>{t("Depth")}</th><th>{t("Felt as")}</th><th>{t("Location")}</th></tr></thead>
                <tbody>
                  {recentRows.slice(0, 20).map(({ e, peak }, i) => (
                    <tr key={i}><td className="mono">{fmtPht(e.pht)}</td><td className="tabular">M{e.mag.toFixed(1)}</td><td className="tabular">{fmtNum(e.depth)} km</td>
                      <td>{peak == null ? "" : peak >= FELT_MMI ? `${roman(peak)} · ${MMI_LABEL[Math.round(peak)]}` : <span className="faint">{t("Not felt")}</span>}</td><td>{e.place}</td></tr>
                  ))}
                  {!recentRows.length && <tr><td colSpan={5} className="faint">{summary.recent.length ? t("None of this week's M4+ earthquakes is likely to have been felt.") : t("No M4+ earthquakes in the last 7 days.")}</td></tr>}
                </tbody>
              </table>
            </div>
          </section>

          <section className="page-section">
            <div className="section-head">
              <div>
                <div className="eyebrow">{t("Activity")}</div>
                <h2>{t("How often the ground shakes")}</h2>
              </div>
            </div>
            <div className="two-charts">
              <div className="card" style={{ padding: 18 }}>
                <div className="eyebrow">{t("M4+ earthquakes per month")}</div>
                <MonthlyBars months={summary.monthly.month} counts={summary.monthly.count} />
              </div>
              <div className="card" style={{ padding: 18 }}>
                <div className="eyebrow">{t("Earthquakes at or above each magnitude, since 2018")}</div>
                <GRChart data={summary.gutenbergRichter} />
                <p className="faint" style={{ fontSize: 12, margin: "6px 0 0" }}>{t("Each step up in magnitude is roughly ten times rarer (the Gutenberg–Richter law).")}</p>
              </div>
            </div>
          </section>

          <section className="page-section">
            <div className="section-head">
              <div>
                <div className="eyebrow">{t("Where you live")}</div>
                <h2>{t("Cities, shaking history and nearby faults")}</h2>
                <p>{t("Strong-shaking events are earthquakes since 1900 large and close enough to have caused roughly intensity VII or more in the city. Potential magnitude is estimated from the mapped length of the nearest active fault.")}</p>
              </div>
            </div>
            <CityTable cities={summary.cities} />
          </section>

          <section className="page-section">
            <div className="section-head">
              <div>
                <div className="eyebrow">{t("How we tested this")}</div>
                <h2>{t("What works, and what doesn't")}</h2>
              </div>
            </div>
            <div className="method-grid">
              <div>
                <h3>{t("Aftershock forecasts beat simpler alternatives")}</h3>
                <p>
                  {t("Each of {n} sequences was forecast using a model fitted only to the others.", { n: summary.aftershock.backtest.sequences })}{" "}
                  {t("Target: {target}, {window}.", { target: t(summary.aftershock.backtest.target), window: t(summary.aftershock.backtest.window) })}
                </p>
                <table className="data-table" style={{ marginTop: 12 }}>
                  <thead><tr><th>{t("Approach")}</th><th>{t("Brier (lower is better)")}</th><th>ROC AUC</th></tr></thead>
                  <tbody>
                    {Object.entries(summary.aftershock.backtest.models).map(([k, v]) => (
                      <tr key={k}><td>{t(k)}</td><td className="tabular">{v["Brier score"]?.toFixed(3)}</td><td className="tabular">{v["ROC AUC"] != null ? v["ROC AUC"].toFixed(2) : "n/a"}</td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div>
                <h3>{t("Long-term probabilities for cities did not pass")}</h3>
                <p>{t("We built city-level probabilities of strong shaking from past earthquakes, trained on 1973–1999 and checked against what actually happened since 2000. None of the variants beat giving every city the same chance. Recent large earthquakes (Bohol 2013, Cotabato 2019, Abra 2022) struck places that had been quiet. So instead of a number we can't stand behind, this page shows each city's documented history and its nearest active fault.")}</p>
                <table className="data-table" style={{ marginTop: 12 }}>
                  <thead><tr><th>{t("Variant")}</th><th>ROC AUC</th><th>{t("Brier vs uniform")}</th></tr></thead>
                  <tbody>
                    {Object.entries(summary.cityHazardTest).map(([k, v]) => (
                      <tr key={k}><td>{t(k)}</td><td className="tabular">{v["ROC AUC"].toFixed(2)}</td><td className="tabular">{t("{a} vs {b}", { a: v.Brier.toFixed(3), b: v["Brier (same chance everywhere)"].toFixed(3) })}</td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
            <p className="faint" style={{ fontSize: 12, marginTop: 24 }}>
              {t("Sources: PHIVOLCS earthquake catalog; USGS ComCat; GEM Global Active Faults Database (CC BY-SA 4.0); GeoNames (CC BY 4.0).")}{" "}
              {tx("Independent project. For official information, follow <a>PHIVOLCS ↗</a>.", {}, { a: (c) => <a href="https://earthquake.phivolcs.dost.gov.ph" target="_blank" rel="noreferrer">{c}</a> })}{" "}
              {tx("See also the <a>volcano methodology</a>.", {}, { a: (c) => <Link to="/methodology">{c}</Link> })}
            </p>
          </section>
        </>
      )}
    </div>
  );
}

function MonthlyBars({ months, counts }: { months: string[]; counts: number[] }) {
  const [ref, { width }] = useSize<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const h = 220, ml = 40, mb = 26, mt = 10;
  const x = scaleBand<number>().domain(months.map((_, i) => i)).range([ml, Math.max(width - 8, ml + 10)]).paddingInner(0.15);
  const y = scaleLinear().domain([0, Math.max(...counts, 1) * 1.08]).range([h - mb, mt]).nice();
  const years = months.map((m, i) => ({ m, i })).filter(({ m }) => m.endsWith("-01"));
  return (
    <div ref={ref} style={{ position: "relative", marginTop: 10 }}>
      {width > 0 && (
        <svg width={width} height={h} role="img" aria-label={t("M4+ earthquakes per month")}>
          {y.ticks(4).map((t) => (
            <g key={t}><line x1={ml} x2={width - 8} y1={y(t)} y2={y(t)} stroke="var(--grid)" /><text x={ml - 6} y={y(t)} dy="0.32em" textAnchor="end" className="axis-text">{t}</text></g>
          ))}
          {counts.map((c, i) => {
            const bw = Math.max(1, Math.min(24, x.bandwidth()));
            const top = y(c), base = y(0);
            const r = Math.min(2, bw / 2, base - top);
            const left = (x(i) ?? 0) + (x.bandwidth() - bw) / 2;
            return (
              <path key={i} fill="var(--series-1)" opacity={hover == null || hover === i ? 1 : 0.55}
                d={`M${left},${base} V${top + r} Q${left},${top} ${left + r},${top} H${left + bw - r} Q${left + bw},${top} ${left + bw},${top + r} V${base} Z`}
                onPointerEnter={() => setHover(i)} onPointerLeave={() => setHover(null)} />
            );
          })}
          <line x1={ml} x2={width - 8} y1={y(0)} y2={y(0)} stroke="var(--axis)" />
          {years.map(({ m, i }) => <text key={m} x={(x(i) ?? 0)} y={h - 8} className="axis-text">{m.slice(0, 4)}</text>)}
        </svg>
      )}
      {hover != null && (
        <div className="tooltip" style={{ top: 0, left: Math.min((x(hover) ?? 0) + 10, width - 150) }}>
          <div className="mono" style={{ fontSize: 11, color: "var(--ink-2)" }}>{months[hover]}</div>
          <div>{tx("{n} M4+ earthquakes", { n: <b className="tabular">{counts[hover]}</b> })}</div>
        </div>
      )}
    </div>
  );
}

function GRChart({ data }: { data: { m: number; n: number }[] }) {
  const [ref, { width }] = useSize<HTMLDivElement>();
  const h = 220, ml = 52, mb = 28, mt = 10;
  const pts = data.filter((d) => d.n > 0);
  const x = scaleLinear().domain([pts[0]?.m ?? 2, (pts[pts.length - 1]?.m ?? 8) + 0.1]).range([ml, Math.max(width - 10, ml + 10)]);
  const y = scaleLog().domain([1, Math.max(...pts.map((d) => d.n))]).range([h - mb, mt]);
  const ticks = [1, 10, 100, 1000, 10000, 100000].filter((t) => t <= y.domain()[1]);
  return (
    <div ref={ref} style={{ marginTop: 10 }}>
      {width > 0 && (
        <svg width={width} height={h} role="img" aria-label={t("Magnitude-frequency distribution")}>
          {ticks.map((t) => (
            <g key={t}><line x1={ml} x2={width - 10} y1={y(t)} y2={y(t)} stroke="var(--grid)" /><text x={ml - 6} y={y(t)} dy="0.32em" textAnchor="end" className="axis-text">{fmtNum(t)}</text></g>
          ))}
          {x.ticks(6).map((t) => <text key={t} x={x(t)} y={h - 8} textAnchor="middle" className="axis-text">M{t}</text>)}
          {pts.map((d) => (
            <circle key={d.m} cx={x(d.m)} cy={y(d.n)} r={3.5} fill="var(--series-1)" stroke="var(--surface-1)" strokeWidth={1.5}
              data-tip-head={t("{mag} or larger", { mag: `M${d.m.toFixed(1)}` })} data-tip={t("{n} earthquakes in the PHIVOLCS catalog since 2018.", { n: d.n.toLocaleString() })} />
          ))}
          <line x1={ml} x2={width - 10} y1={h - mb} y2={h - mb} stroke="var(--axis)" />
        </svg>
      )}
    </div>
  );
}

function CityTable({ cities }: { cities: QuakeSummary["cities"] }) {
  const [q, setQ] = useState("");
  const [limit, setLimit] = useState(25);
  const rows = cities.filter((c) => c.name.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <div>
      <input className="search" style={{ marginBottom: 12, width: "100%" }} placeholder={t("Search {n} cities…", { n: cities.length })} value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="card" style={{ padding: 6, overflowX: "auto" }}>
        <table className="data-table">
          <thead>
            <tr><th>{t("City")}</th><th>{t("Population")}</th><th>{t("Strong-shaking events since 1900")}</th><th>{t("Strongest")}</th><th>{t("Nearest active fault")}</th><th>{t("Distance")}</th><th>{t("Potential magnitude")}</th></tr>
          </thead>
          <tbody>
            {rows.slice(0, limit).map((c) => (
              <tr key={`${c.name}-${c.lat}`}>
                <td>{c.name}</td>
                <td className="tabular">{c.population.toLocaleString()}</td>
                <td className="tabular">{c.historicalStrong}</td>
                <td className="tabular">{c.strongest ?? "n/a"}</td>
                <td>{c.fault ?? "n/a"}{c.faultSlip ? <span className="faint"> · {t(c.faultSlip.replace(/_/g, " ").toLowerCase())}</span> : null}</td>
                <td className="tabular">{c.faultKm != null ? `${c.faultKm} km` : "n/a"}</td>
                <td className="tabular">{c.faultMmax != null ? `~M${c.faultMmax.toFixed(1)}` : "n/a"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.length > limit && <button className="btn" style={{ marginTop: 12 }} onClick={() => setLimit((l) => l + 50)}>{t("Show more")}</button>}
    </div>
  );
}

function ImpactSummary({ impacted }: { impacted: { mmi: number; place: Place }[] }) {
  const bands = [8, 7, 6, 5, 4, 3].map((L) => {
    const xs = impacted.filter((x) => Math.round(x.mmi) === L || (L === 8 && x.mmi >= 7.5));
    return { L, n: xs.length, pop: xs.reduce((s, x) => s + x.place.population, 0) };
  }).filter((b) => b.n > 0);
  if (!bands.length) return null;
  return (
    <div className="imp-bands">
      {bands.map((b) => (
        <div key={b.L} data-tip-head={t("Intensity {level} · {label}", { level: roman(b.L), label: MMI_LABEL[b.L] })} data-tip={MMI_EFFECT[b.L] ?? undefined} tabIndex={0}>
          <i style={{ background: b.L >= 5 ? EMBER[Math.min(4, b.L - 5)] : FELT_TINT }}>{roman(b.L)}</i>
          <span>{b.pop > 0 && <>{tx("<b>{pop}</b> people", { pop: b.pop.toLocaleString() })} · </>}{b.n === 1 ? t("{n} place", { n: b.n }) : t("{n} places", { n: b.n })}</span>
          <span className="faint">{MMI_LABEL[b.L]}</span>
        </div>
      ))}
    </div>
  );
}

/** One plain sentence on who felt the selected earthquake, or why nobody did. */
function FeltLine({ q, impacted, nearest }: { q: Candidate; impacted: { mmi: number; place: Place }[]; nearest: { km: number; place: Place | null } | null }) {
  if (!impacted.length) {
    const why = !nearest?.place ? t("By this estimate it was too far from any town.")
      : nearest.km > 100 ? t("By this estimate the nearest town, {town}, is {km} km away.", { town: nearest.place.name, km: Math.round(nearest.km) })
      : q.depth > 70 ? t("By this estimate it was {km} km deep.", { km: Math.round(q.depth) })
      : t("By this estimate it was too small to notice at {town}, {km} km away.", { town: nearest.place.name, km: Math.round(nearest.km) });
    return <p className="felt-line"><b>{t("Probably not felt.")}</b> {why}</p>;
  }
  const top = Math.round(impacted[0].mmi);
  const pop = impacted.reduce((s, x) => s + x.place.population, 0);
  // one whole sentence per case: one town or several, and the people counted plainly, in millions, or not at all
  const one = impacted.length === 1;
  const vars = { n: impacted.length.toLocaleString(), level: roman(top), label: MMI_LABEL[top].toLowerCase() };
  const line = !(pop > 0)
    ? (one ? tx("<b>Likely felt in {n} town</b>, up to intensity {level} ({label}).", vars)
           : tx("<b>Likely felt in {n} towns</b>, up to intensity {level} ({label}).", vars))
    : pop >= 1e6
      ? (one ? tx("<b>Likely felt in {n} town</b> (about {pop} million people), up to intensity {level} ({label}).", { ...vars, pop: (pop / 1e6).toFixed(1) })
             : tx("<b>Likely felt in {n} towns</b> (about {pop} million people), up to intensity {level} ({label}).", { ...vars, pop: (pop / 1e6).toFixed(1) }))
      : (one ? tx("<b>Likely felt in {n} town</b> (about {pop} people), up to intensity {level} ({label}).", { ...vars, pop: pop.toLocaleString() })
             : tx("<b>Likely felt in {n} towns</b> (about {pop} people), up to intensity {level} ({label}).", { ...vars, pop: pop.toLocaleString() }));
  return (
    <p className="felt-line">
      {line}
      {top < 5 ? ` ${t("Shaking this light does not usually cause damage.")}` : ""}
    </p>
  );
}

function QuakeList({ items, sel, onPick, empty = t("None") }: { items: Candidate[]; sel?: string; onPick: (k: string) => void; empty?: string }) {
  if (!items.length) return <div className="faint" style={{ fontSize: 12, padding: "6px 8px" }}>{empty}</div>;
  return (
    <ul className="qlist">
      {items.map((c) => (
        <li key={c.key}>
          <button className={`qrow ${sel === c.key ? "on" : ""}`} onClick={() => onPick(c.key)}>
            <b className="tabular">M{c.mag.toFixed(1)}</b>
            <span>{c.peak != null && c.peak >= FELT_MMI && <i className="q-int" style={{ background: c.peak >= 4.5 ? EMBER[Math.min(4, Math.round(c.peak) - 5)] : FELT_TINT }} data-tip={t("Estimated intensity {level} ({label}) at the nearest town", { level: roman(c.peak), label: MMI_LABEL[Math.round(c.peak)].toLowerCase() })}>{roman(c.peak)}</i>}{c.place.replace(/\s*\((?:Municipality Of )?[^)]*\)\s*$/, "")}</span>
            <span className="mono faint">{c.time ? listDate(c.time) : ""}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}
