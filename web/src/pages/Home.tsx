import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { AlertChip, BadgeChip, RiskChip, Sparkline, ValueChip } from "../components/bits";
import { Hud } from "../components/Hud";
import { SheetHandle, useSheet } from "../components/Sheet";
import { BRAND } from "../lib/brand";
import type { AftershockOutlook, Manifest, QuakeCatalog, QuakeSummary, VolcanoSummary } from "../lib/data";
import { EMBER, isErupting, loadManifest, loadQuakeCatalog, loadQuakeSummary, loadVolcanoes, magColor, probColor } from "../lib/data";
import { fmtDate, fmtPct, timeAgo } from "../lib/format";
import { focusKey, takeReturnFrom } from "../lib/navMemory";
import type { ActiveStorm, FloodWatch, Muni, TyphoonSummary, WatchProvince } from "../lib/hazards";
import { RAIN_CLASS, WATCH_STALE_HOURS, loadFloodWatch, loadMunis, loadTyphoonSummary, rainClass, stormInfo, watchAgeHours, watchByProvince } from "../lib/hazards";
import type { AirProvince, AirWatch } from "../lib/air";
import { AIR_CLASS, AIR_TINT, airByProvince, fireCounts, freshAir, loadAirWatch } from "../lib/air";
import { FIRE_COLOR } from "../three/AirLayer";
import { RAIN_TINT } from "../three/RainLayer";
import { ArchipelagoScene, type Layers } from "../three/ArchipelagoScene";
import { windColor } from "../three/TyphoonTracks";
import { IMAGERY } from "../three/tiles/TiledTerrain";
import PAGES from "../lib/pages.json";
import { t } from "../lib/i18n";
import { ShareButton } from "../components/ShareButton";
import { viewUrl } from "../lib/share";

/** equal bands of each colour, left to right: a scale shown as steps, not a blend */
const steps = (colors: string[]) => `linear-gradient(90deg, ${colors.map((c, i) => `${c} ${(i / colors.length) * 100}% ${((i + 1) / colors.length) * 100}%`).join(", ")})`;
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
  const [layers, setLayers] = useState<Layers>({ volcanoes: true, quakes: true, typhoons: true, floods: true, air: true });
  const [air, setAir] = useState<AirWatch | null>(null);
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
    loadAirWatch().then((w) => { setAir(freshAir(w)); loadMunis().then(setMunis); }).catch(() => null);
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

  // air: provinces whose haziest model square is past DENR's "Good" band today, and the last day's fires
  const hazyProvinces = useMemo(() => (air?.air && munis ? airByProvince(air.air, munis, air.air.today).filter((p) => p.cls >= 1) : []), [air, munis]);
  const fireStats = useMemo(() => (air?.fires ? fireCounts(air.fires) : null), [air]);
  const recentFires = useMemo(() => { const cut = Date.now() - 24 * 3600e3; return air?.fires ? air.fires.points.filter((p) => !p[7] && new Date(p[2]).getTime() >= cut) : null; }, [air]);
  const taalGas = air?.gas?.volcanoes.find((v) => v.slug === "taal");
  const vogNow = !!taalGas && (taalGas.vogReported || !!taalGas.vogWatch?.[0]?.favourable);
  const airSpots = useMemo(() => hazyProvinces.slice(0, 3).map((p) => ({ key: `a:${p.province}`, lat: p.lat, lon: p.lon })), [hazyProvinces]);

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
  const selectAir = (p: AirProvince) => go(`a:${p.province}`, `/air?province=${encodeURIComponent(p.province)}`);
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
        sequences={sequences} storms={storms} rain={watch} floodSpots={[...floodSpots, ...airSpots]} fires={recentFires} />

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

        {air && (air.air || air.fires || air.gas) && (
          <section className="hz">
            <header className="hz-head">
              <button className={`layer ${layers.air ? "on" : ""}`} onClick={() => toggle("air")} aria-pressed={layers.air}>
                <i style={{ background: FIRE_COLOR, color: FIRE_COLOR }} />{t("Air")}
              </button>
              <span className="faint mono">{t("Haze · fires · gas")}</span>
            </header>
            {hazyProvinces.length > 0 && (
              <ul className="vlist">
                {hazyProvinces.slice(0, 3).map((p) => (
                  <li key={p.province}>
                    <button className={`vrow ${hovered === `a:${p.province}` ? "on" : ""}`} onPointerEnter={() => setHovered(`a:${p.province}`)} onPointerLeave={() => setHovered(null)}
                      onFocus={() => setHovered(`a:${p.province}`)} onClick={() => selectAir(p)}>
                      <div className="vname"><span>{p.province}</span><span className="faint">{AIR_CLASS[p.cls]}</span></div>
                      <div className="vmeta"><ValueChip value={`${p.mean} µg/m³`} color={AIR_TINT[p.cls]} text="PM2.5" tipHead={t("Fine particles today")}
                        tip={t("The daily average in the province's haziest model square. A model estimate in 45 km squares.")} /></div>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {(hazyProvinces.length === 0 || vogNow) && (
              <div className="hz-empty">
                <b>{vogNow ? (taalGas!.vogReported ? t("Vog reported at Taal") : t("Vog conditions at Taal")) : air.air ? t("Good air everywhere") : t("Fires seen from space")}</b>
                <span>
                  {vogNow && (taalGas!.vogReported ? t("PHIVOLCS noted vog in its latest Taal bulletin.") : t("A lot of gas and calm air: the conditions vog has been reported in."))}
                  {!vogNow && air.air && t("No model square over land averages more than 25 µg/m³ of fine particles today.")}
                  {fireStats && <>{" "}{fireStats.last24 === 1 ? t("{n} fire was seen from space in the last 24 hours.", { n: fireStats.last24 }) : t("{n} fires were seen from space in the last 24 hours.", { n: fireStats.last24.toLocaleString() })}</>}
                </span>
              </div>
            )}
            <Link to={vogNow ? "/air?volcano=taal" : "/air"} className="more">{t("Haze map, fires and volcanic gas →")}</Link>
          </section>
        )}

        <section className="hz">
          <header className="hz-head"><span className="layer on disabled"><i style={{ background: "var(--ember-4)", color: "var(--ember-4)" }} />{t("For your website")}</span></header>
          <Link to="/widgets" className="embed-teaser">
            <b>{t("Hazard cards for your website →")}</b>
            <span>{t("Free cards with a town's flood and landslide ratings or a volcano's alert level, for a council, school, resort or news site.")}</span>
          </Link>
        </section>

        <p className="panel-credit">{IMAGERY.attribution} · {t("Elevation: AWS Terrain Tiles")}</p>
      </aside>

      {/* one line per layer: a swatch for its scale, its name, and what the ends mean; details are in the tips */}
      <div className="map-legend glass">
        {layers.volcanoes && (
          <div className="lg-row" tabIndex={0} data-tip-head={t("Volcano risk index")} data-tip={t("A beacon's height and colour show the eruption risk index: Very low, Low, Moderate, High or Very high.")}>
            <i className="lg-ramp" style={{ background: steps(EMBER) }} /><span>{t("Volcano risk index")}</span><small>{t("low to very high")}</small>
          </div>
        )}
        {layers.quakes && sequences.length > 0 && (
          <div className="lg-row" tabIndex={0} data-tip-head={t("Active aftershock sequences")} data-tip={t("The large marker is the mainshock; the dots are its aftershocks of M3 or more, the newest brightest.")}>
            <i className="lg-dot" style={{ background: magColor(7.8), color: magColor(7.8) }} /><span>{t("Aftershocks")}</span><small>{t("newest brightest")}</small>
          </div>
        )}
        {layers.typhoons && storms.length > 0 && (
          <div className="lg-row" tabIndex={0} data-tip-head={t("Active storms · track and forecast")} data-tip={t("The track's colour follows the wind: storm, typhoon, strong typhoon, super typhoon. The dashed part is the forecast.")}>
            <i className="lg-ramp line" style={{ background: steps([40, 80, 110, 140].map(windColor)) }} /><span>{t("Storm tracks")}</span><small>{t("storm to super typhoon")}</small>
          </div>
        )}
        {layers.floods && watch && heavyProvinces.length > 0 && (
          <div className="lg-row" tabIndex={0} data-tip-head={t("Rain · fallen or forecast, wettest day")} data-tip={t("Strokes mark heavy rain: 50 mm in a day (heavy), 100 mm (intense) and 200 mm (torrential).")}>
            <i className="lg-ramp hatch" style={{ ["--c" as string]: RAIN_TINT[3] }} /><span>{t("Heavy rain")}</span><small>50, 100, 200 mm</small>
          </div>
        )}
        {layers.air && recentFires && recentFires.length > 0 && (
          <div className="lg-row" tabIndex={0} data-tip-head={t("Fires seen from space")} data-tip={t("Heat detected by satellite in the last 24 hours: grass and forest fires, burning fields and dumps, some industrial flares.")}>
            <i className="lg-dot" style={{ background: FIRE_COLOR, color: FIRE_COLOR }} /><span>{t("Fires")}</span><small>{t("last 24 hours")}</small>
          </div>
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
          <RiskChip score={v.risk.score} bandIndex={v.risk.bandIndex} erupting={isErupting(v)} />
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
