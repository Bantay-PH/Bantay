import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { AlertChip, BadgeChip, RiskChip, Sparkline, ValueChip } from "../components/bits";
import { Hud } from "../components/Hud";
import { SheetHandle, useSheet } from "../components/Sheet";
import { BRAND } from "../lib/brand";
import type { AftershockOutlook, Manifest, QuakeCatalog, QuakeSummary, VolcanoSummary } from "../lib/data";
import { EMBER, loadManifest, loadQuakeCatalog, loadQuakeSummary, loadVolcanoes, magColor, probColor } from "../lib/data";
import { fmtDate, fmtPct, timeAgo } from "../lib/format";
import { focusKey, takeReturnFrom } from "../lib/navMemory";
import type { ActiveStorm, FloodWatch, Muni, TyphoonSummary, WatchProvince } from "../lib/hazards";
import { RAIN_CLASS, WATCH_STALE_HOURS, loadFloodWatch, loadMunis, loadTyphoonSummary, rainClass, stormInfo, watchAgeHours, watchByProvince } from "../lib/hazards";
import { RAIN_TINT } from "../three/RainLayer";
import { ArchipelagoScene, type Layers } from "../three/ArchipelagoScene";
import { windColor } from "../three/TyphoonTracks";
import { IMAGERY } from "../three/tiles/TiledTerrain";
import PAGES from "../lib/pages.json";
import { t } from "../lib/i18n";
import { ShareButton } from "../components/ShareButton";
import { viewUrl } from "../lib/share";

const shortDate = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "Asia/Manila" });
const longDate = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Manila" });
export const seqTitle = (s: AftershockOutlook) => s.near ? (s.near.province ?? s.near.name) : s.place.replace(/^.* of /, "").replace(/, Philippines$/, "");

export function Home() {
  const [volcanoes, setVolcanoes] = useState<VolcanoSummary[]>([]);
  const [manifest, setManifest] = useState<Manifest | null>(null);
  const [quakes, setQuakes] = useState<QuakeSummary | null>(null);
  const [catalog, setCatalog] = useState<QuakeCatalog | null>(null);
  const [tySum, setTySum] = useState<TyphoonSummary | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  const [focused, setFocused] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [layers, setLayers] = useState<Layers>({ volcanoes: true, quakes: true, typhoons: true, floods: true });
  const [watch, setWatch] = useState<FloodWatch | null>(null);
  const [munis, setMunis] = useState<Map<number, Muni> | null>(null);
  const [returnFrom] = useState(() => takeReturnFrom());
  const navigate = useNavigate();
  const sheet = useSheet("peek");

  useEffect(() => {
    loadVolcanoes().then(setVolcanoes);
    loadManifest().then(setManifest).catch(() => null);
    loadQuakeSummary().then(setQuakes).catch(() => null);
    loadQuakeCatalog().then(setCatalog).catch(() => null);
    loadTyphoonSummary().then(setTySum).catch(() => null);
    loadFloodWatch().then((w) => { if (watchAgeHours(w) <= WATCH_STALE_HOURS) { setWatch(w); loadMunis().then(setMunis); } }).catch(() => null);
    document.title = t(PAGES.home.title);
  }, []);

  const monitored = useMemo(() => volcanoes.filter((v) => v.monitored).sort((a, b) => b.risk.score - a.risk.score), [volcanoes]);
  const others = useMemo(() => volcanoes.filter((v) => !v.monitored).sort((a, b) => b.risk.score - a.risk.score), [volcanoes]);
  const sequences = useMemo(() => [...(quakes?.aftershock.live ?? [])].sort((a, b) => b.next7.p_m5 - a.next7.p_m5), [quakes]);
  const storms = tySum?.active ?? [];
  const season = tySum?.season ?? null;
  const rainProvinces = useMemo(() => (watch && munis ? watchByProvince(watch, munis) : []), [watch, munis]);
  // the home page lists only provinces with heavy rain (50 mm or more in a day, fallen or forecast)
  const heavyProvinces = useMemo(() => rainProvinces.filter((p) => p.heavy.length), [rainProvinces]);
  const floodSpots = useMemo(() => heavyProvinces.slice(0, 3).map((p) => ({ key: `f:${p.province}`, lat: p.lat, lon: p.lon })), [heavyProvinces]);

  // Same gesture for every hazard: zoom in on the map, then open its page.
  const go = (key: string, to: string) => {
    setFocused(key);
    window.setTimeout(() => navigate(to), 1150);
  };
  const selectVolcano = (slug: string) => go(slug, `/volcano/${slug}`);
  const selectSequence = (s: AftershockOutlook) => {
    go(`q:${s.id}`, `/earthquakes?seq=${encodeURIComponent(s.id)}`);
  };
  const selectStorm = (a: ActiveStorm) => {
    go(`t:${a.id}`, `/typhoons?active=${a.id}`);
  };
  const selectRain = (p: WatchProvince) => go(`f:${p.province}`, `/floods?province=${encodeURIComponent(p.province)}`);
  const onSelect = (key: string) => {
    if (key.startsWith("q:")) { const s = sequences.find((x) => `q:${x.id}` === key); if (s) selectSequence(s); }
    else if (key.startsWith("t:")) { const a = storms.find((x) => `t:${x.id}` === key); if (a) selectStorm(a); }
    else selectVolcano(key);
  };
  const toggle = (k: keyof Layers) => setLayers((l) => ({ ...l, [k]: !l[k] }));

  return (
    <div className="home">
      <Hud fixed />
      <ArchipelagoScene volcanoes={volcanoes} hovered={hovered} focused={focused} onHover={setHovered} onSelect={onSelect}
        returnFrom={returnFrom ? focusKey(returnFrom) : null} layers={layers} quakeCatalog={catalog}
        sequences={sequences} storms={storms} rain={watch} floodSpots={floodSpots} />

      <aside className={`home-panel glass sheet ${sheet.state} ${focused ? "leaving" : ""} ${returnFrom ? "returning" : ""}`}>
        <SheetHandle sheet={sheet} label={t("hazard panel")} />
        <div className="home-top">
          <div className="eyebrow"><span className="live-dot" /> {t("Live · {date}", { date: manifest ? fmtDate(manifest.latestBulletinDate) : "n/a" })}</div>
          <ShareButton kind="home" compact get={() => ({ title: document.title, url: viewUrl("/"),
            text: t("BANTAY: a live hazard watch for the Philippines. Volcanoes, earthquakes, typhoons and floods on one map.") })} />
        </div>
        <h1 className="home-title">{t("Every hazard.")}</h1>
        <p className="lede">{BRAND.description}</p>

        <section className="hz">
          <header className="hz-head">
            <button className={`layer ${layers.volcanoes ? "on" : ""}`} onClick={() => toggle("volcanoes")} aria-pressed={layers.volcanoes}>
              <i style={{ background: EMBER[3] }} />{t("Volcanoes")}
            </button>
            <span className="faint mono">{t("Risk index")}</span>
          </header>
          <ul className="vlist">
            {monitored.map((v) => (
              <VolcanoRow key={v.slug} v={v} hovered={hovered === v.slug} onHover={setHovered} onSelect={selectVolcano} />
            ))}
          </ul>
          <button className="more" onClick={() => setShowAll((s) => !s)} aria-expanded={showAll}>
            {showAll ? t("Hide {n} other active volcanoes", { n: others.length }) : t("Show {n} other active volcanoes", { n: others.length })}
          </button>
          {showAll && (
            <ul className="vlist small">
              {others.map((v) => (
                <VolcanoRow key={v.slug} v={v} hovered={hovered === v.slug} onHover={setHovered} onSelect={selectVolcano} />
              ))}
            </ul>
          )}
        </section>

        <section className="hz">
          <header className="hz-head">
            <button className={`layer ${layers.quakes ? "on" : ""}`} onClick={() => toggle("quakes")} aria-pressed={layers.quakes}>
              <i style={{ background: EMBER[2] }} />{t("Earthquakes")}
            </button>
            <span className="faint mono">{t("Aftershock outlook")}</span>
          </header>
          {quakes && (sequences.length ? (
            <ul className="vlist">
              {sequences.map((s) => (
                <SequenceRow key={s.id} s={s} hovered={hovered === `q:${s.id}`} onHover={setHovered} onSelect={selectSequence}
                  tested={quakes?.aftershock.backtest.sequences} />
              ))}
            </ul>
          ) : (
            <div className="hz-empty"><b>{t("No active aftershock sequence")}</b><span>{t("Shown here after any M6+ in the last 30 days or M7+ in the last year.")}</span></div>
          ))}
          <Link to="/earthquakes" className="more">{t("All earthquakes since 2018 →")}</Link>
        </section>

        <section className="hz">
          <header className="hz-head">
            <button className={`layer ${layers.typhoons ? "on" : ""}`} onClick={() => toggle("typhoons")} aria-pressed={layers.typhoons}>
              <i style={{ background: EMBER[4] }} />{t("Typhoons")}
            </button>
            <span className="faint mono">{t("Sustained wind")}</span>
          </header>
          {tySum && (storms.length ? (
            <ul className="vlist">
              {storms.map((a) => (
                <StormRow key={a.id} a={a} hovered={hovered === `t:${a.id}`} onHover={setHovered} onSelect={selectStorm} />
              ))}
            </ul>
          ) : (
            <div className="hz-empty">
              <b>{t("No active tropical cyclone")}</b>
              <span>
                {season
                  ? (season.latest[0]
                    ? t("{n} storms entered the Philippine area in {year}; the latest, {name}, on {date}.",
                      { n: season.storms, year: season.year, name: season.latest[0].local ?? season.latest[0].name, date: shortDate(season.latest[0].start) })
                    : t("{n} storms entered the Philippine area in {year}.", { n: season.storms, year: season.year }))
                  : t("Checked against GDACS every 3 hours.")}
                {" "}{t("Official warnings: PAGASA.")}
              </span>
            </div>
          ))}
          <Link to="/typhoons" className="more">{t("Typhoon tracks since 1980 →")}</Link>
        </section>

        <section className="hz">
          <header className="hz-head">
            <button className={`layer ${layers.floods ? "on" : ""}`} onClick={() => toggle("floods")} aria-pressed={layers.floods}>
              <i style={{ background: RAIN_TINT[2] }} />{t("Floods")}
            </button>
            <span className="faint mono">{t("Rain watch")}</span>
          </header>
          {watch ? (heavyProvinces.length ? (
            <ul className="vlist">
              {heavyProvinces.slice(0, 3).map((p) => (
                <RainRow key={p.province} p={p} hovered={hovered === `f:${p.province}`} onHover={setHovered} onSelect={selectRain} />
              ))}
            </ul>
          ) : (
            <div className="hz-empty">
              <b>{t("No heavy rain")}</b>
              <span>{t("No town has had or expects 50 mm or more in a day, from yesterday through the next 2 days. Checked every 6 hours. Official warnings: PAGASA.")}</span>
            </div>
          )) : (
            <div className="hz-empty"><b>{t("Rain watch unavailable")}</b><span>{t("Flood maps and history are on the floods page. Official warnings: PAGASA.")}</span></div>
          )}
          <Link to="/floods" className="more">{heavyProvinces.length > 3 ? t("{n} more provinces, flood maps and history →", { n: heavyProvinces.length - 3 }) : t("Flood maps, history and rain watch →")}</Link>
        </section>

        <p className="panel-credit">{IMAGERY.attribution} · {t("Elevation: AWS Terrain Tiles")}</p>
      </aside>

      <div className="map-legend glass">
        {layers.volcanoes && (
          <>
            <div className="eyebrow" style={{ marginBottom: 8 }}>{t("Beacon height = volcano risk index")}</div>
            <div className="legend-ramp">
              {[t("Low"), t("Guarded"), t("Elevated"), t("High"), t("Very high")].map((b, i) => (
                <span key={i}><i style={{ background: EMBER[i] }} />{b}</span>
              ))}
            </div>
          </>
        )}
        {layers.quakes && sequences.length > 0 && (
          <>
            <div className="eyebrow" style={{ margin: layers.volcanoes ? "12px 0 8px" : "0 0 8px" }}>{t("Active aftershock sequences")}</div>
            <div className="legend-ramp">
              <span><i style={{ background: magColor(7.8) }} />{t("Mainshock")}</span>
              <span><i style={{ background: EMBER[2], borderRadius: "50%", width: 7, height: 7 }} />{t("Aftershocks M3+, newest brightest")}</span>
            </div>
          </>
        )}
        {layers.typhoons && storms.length > 0 && (
          <>
            <div className="eyebrow" style={{ margin: layers.volcanoes || layers.quakes ? "12px 0 8px" : "0 0 8px" }}>{t("Active storms · track and forecast")}</div>
            <div className="legend-ramp">
              {([[t("Storm"), 40], [t("Typhoon"), 80], [t("Strong @storm"), 110], [t("Super"), 140]] as const).map(([l, w]) => (
                <span key={w}><i className="line" style={{ background: windColor(w) }} />{l}</span>
              ))}
              <span><i className="line dashed" />{t("Forecast")}</span>
            </div>
          </>
        )}
        {layers.floods && watch && heavyProvinces.length > 0 && (
          <>
            <div className="eyebrow" style={{ margin: "12px 0 8px" }}>{t("Rain · fallen or forecast, wettest day")}</div>
            <div className="legend-ramp">
              {([[t("50 mm heavy"), 2], [t("100 intense"), 3], [t("200 torrential"), 4]] as const).map(([l, c]) => (
                <span key={c}><i className="rain-swatch" style={{ ["--c" as string]: RAIN_TINT[c] }} />{l}</span>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function VolcanoRow({ v, hovered, onHover, onSelect }: {
  v: VolcanoSummary; hovered: boolean; onHover: (s: string | null) => void; onSelect: (s: string) => void;
}) {
  return (
    <li>
      <button
        className={`vrow ${hovered ? "on" : ""}`}
        onPointerEnter={() => onHover(v.slug)}
        onPointerLeave={() => onHover(null)}
        onFocus={() => onHover(v.slug)}
        onClick={() => onSelect(v.slug)}
      >
        <div className="vname">
          <span>{v.name}</span>
          <span className="faint">{v.province}</span>
        </div>
        <div className="vmeta">
          {v.monitored ? <AlertChip level={v.alert?.level} compact /> : <span className="faint" style={{ fontSize: 12 }}>{v.lastEruption?.year ? t("Last eruption {year}", { year: v.lastEruption.year }) : t("No historical eruption")}</span>}
          {v.monitored && <Sparkline values={v.spark} width={64} height={22} tipHead={t("Risk index · last {n} days", { n: v.spark.length })}
            label={v.spark.length > 1 ? t("From {from} to {to} over the last {n} days.", { from: Math.round(v.spark[0]), to: Math.round(v.spark[v.spark.length - 1]), n: v.spark.length }) : undefined} />}
          <RiskChip score={v.risk.score} bandIndex={v.risk.bandIndex} band={v.risk.band} />
        </div>
      </button>
    </li>
  );
}

function SequenceRow({ s, hovered, onHover, onSelect, tested }: {
  s: AftershockOutlook; hovered: boolean; onHover: (k: string | null) => void; onSelect: (s: AftershockOutlook) => void; tested?: number;
}) {
  const key = `q:${s.id}`;
  const weekly = s.weekly ?? [];
  return (
    <li>
      <button className={`vrow has-note ${hovered ? "on" : ""}`} onPointerEnter={() => onHover(key)} onPointerLeave={() => onHover(null)}
        onFocus={() => onHover(key)} onClick={() => onSelect(s)}>
        <div className="vname">
          <span>{seqTitle(s)}</span>
          <span className="faint">{timeAgo(s.time, true)}</span>
        </div>
        <div className="vmeta">
          <BadgeChip badge="M" color={magColor(s.mag)} dark={s.mag >= 7} text={s.mag.toFixed(1)}
            tipHead={t("Mainshock · M{mag}", { mag: s.mag.toFixed(1) })}
            tip={t("{place}, {date} at {depth} km depth.", { place: s.place.replace(/, Philippines$/, ""), date: shortDate(s.time), depth: Math.round(s.depth) })} />
          {weekly.length > 1 && <Sparkline values={weekly} max={Math.max(...weekly)} width={64} height={22} tipHead={t("Aftershocks per week")}
            label={t("M3 or larger: {first} in the first week, {latest} in the latest full week.", { first: weekly[0], latest: weekly[weekly.length - 1] })} />}
          <ValueChip value={fmtPct(s.next7.p_m5)} color={probColor(s.next7.p_m5)} text="M5+" tipHead={t("Aftershock outlook · 7 days")}
            tip={t("{p5} chance of an M5 or larger aftershock in the next 7 days; {p6} for M6+.", { p5: fmtPct(s.next7.p_m5), p6: fmtPct(s.next7.p_m6) })
              + (tested ? ` ${t("From a model tested on {n} Philippine sequences.", { n: tested })}` : "")} />
        </div>
        <span className="vnote" data-tip-head={t("Aftershocks so far")} data-tip={s.aftershocks == null ? undefined
          : s.largestAftershock ? t("{n} of M3 or larger since the mainshock; the largest was M{mag}.", { n: s.aftershocks.toLocaleString(), mag: s.largestAftershock })
          : t("{n} of M3 or larger since the mainshock.", { n: s.aftershocks.toLocaleString() })}>
          {t("M{mag} earthquake on {date}.", { mag: s.mag.toFixed(1), date: longDate(s.time) })}{" "}
          {s.lastWeek != null ? (s.lastWeek > 0 ? t("Aftershocks continue: {n} of M3 or larger last week.", { n: s.lastWeek }) : t("No M3 or larger aftershock last week.")) : t("Aftershocks continue.")}
        </span>
      </button>
    </li>
  );
}

function RainRow({ p, hovered, onHover, onSelect }: {
  p: WatchProvince; hovered: boolean; onHover: (k: string | null) => void; onSelect: (p: WatchProvince) => void;
}) {
  const key = `f:${p.province}`;
  const c = rainClass(p.mm);
  const day = new Date(`${p.day}T12:00:00+08:00`).toLocaleDateString("en-GB", { weekday: "long", timeZone: "Asia/Manila" });
  const n = p.heavy.length, k = p.prone.length;
  // one whole sentence per case: one town or several, and none, one or several of them flood-prone
  const note = k === 0
    ? (n === 1 ? t("{n} town has 50 mm or more in a day.", { n }) : t("{n} towns have 50 mm or more in a day.", { n }))
    : k === 1
      ? (n === 1 ? t("{n} town has 50 mm or more in a day; {k} is flood-prone.", { n, k }) : t("{n} towns have 50 mm or more in a day; {k} is flood-prone.", { n, k }))
      : t("{n} towns have 50 mm or more in a day; {k} are flood-prone.", { n, k }); // several flood-prone towns means several towns
  return (
    <li>
      <button className={`vrow has-note ${hovered ? "on" : ""}`} onPointerEnter={() => onHover(key)} onPointerLeave={() => onHover(null)}
        onFocus={() => onHover(key)} onClick={() => onSelect(p)}>
        <div className="vname">
          <span>{p.province}</span>
          <span className="faint">{p.fell ? t("fell on {day}", { day }) : t("forecast {day}", { day })}</span>
        </div>
        <div className="vmeta">
          <ValueChip value={`${p.mm} mm`} color={RAIN_TINT[c]} text={RAIN_CLASS[c]} tipHead={t("Rain in a day")}
            tip={[
              p.fell ? t("Up to {mm} mm on the wettest day, already fallen.", { mm: p.mm }) : t("Up to {mm} mm on the wettest day, still forecast.", { mm: p.mm }),
              t("Classes: 30 mm moderate, 50 mm heavy, 100 mm intense, 200 mm torrential."),
              t("A rain watch, not a flood forecast."),
            ].join(" ")} />
        </div>
        <span className="vnote">{note}</span>
      </button>
    </li>
  );
}

/* GDACS alert colours are a fixed set: one whole sentence each. */
function alertTip(alert: string) {
  const level = alert.toLowerCase();
  return level === "green" ? t("GDACS green alert for expected impact.")
    : level === "orange" ? t("GDACS orange alert for expected impact.")
    : level === "red" ? t("GDACS red alert for expected impact.")
    : t("GDACS {level} alert for expected impact.", { level });
}

function StormRow({ a, hovered, onHover, onSelect }: {
  a: ActiveStorm; hovered: boolean; onHover: (k: string | null) => void; onSelect: (a: ActiveStorm) => void;
}) {
  const key = `t:${a.id}`;
  const info = stormInfo(a);
  const color = windColor(info.windKt);
  const moving = !info.heading ? null
    : info.speedKmh ? t("Moving {heading} at {speed} km/h.", { heading: info.heading, speed: Math.round(info.speedKmh) })
    : t("Moving {heading}.", { heading: info.heading });
  return (
    <li>
      <button className={`vrow ${hovered ? "on" : ""}`} onPointerEnter={() => onHover(key)} onPointerLeave={() => onHover(null)}
        onFocus={() => onHover(key)} onClick={() => onSelect(a)}>
        <div className="vname">
          <span>{a.name}</span>
          <span className="faint" data-tip-head={info.moving ? t("Movement") : undefined}
            data-tip={[moving, a.alert ? alertTip(a.alert) : null].filter(Boolean).join(" ") || undefined}>
            {info.heading ? t("Heading {heading}", { heading: info.heading }) : info.cat?.label ?? t("Tropical cyclone")}</span>
        </div>
        <div className="vmeta">
          <BadgeChip badge={info.cat?.code ?? "TC"} color={color} dark={(info.windKt ?? 0) >= 100} text={info.cat?.short ?? t("Cyclone")}
            tipHead={info.cat ? info.cat.label : undefined} tip={info.cat ? t("PAGASA category, from the storm's sustained wind.") : undefined} />
          {info.winds.length > 1 && <Sparkline values={info.winds} max={Math.max(...info.winds)} width={64} height={22} tipHead={t("Wind along the track")}
            label={t("From {from} to {to} km/h, including the forecast.", { from: Math.round(info.winds[0]), to: Math.round(info.winds[info.winds.length - 1]) })} />}
          <ValueChip value={info.windKmh != null ? String(Math.round(info.windKmh)) : "n/a"} color={color} text="km/h"
            tipHead={t("Sustained wind")} tip={info.windKmh != null ? t("About {speed} km/h near the centre now (GDACS).", { speed: Math.round(info.windKmh) }) : undefined} />
        </div>
      </button>
    </li>
  );
}
