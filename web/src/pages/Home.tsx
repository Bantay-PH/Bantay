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
    document.title = PAGES.home.title;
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
        <SheetHandle sheet={sheet} label="hazard panel" />
        <div className="eyebrow"><span className="live-dot" /> Live · {manifest ? fmtDate(manifest.latestBulletinDate) : "n/a"}</div>
        <h1 className="home-title">Every hazard.</h1>
        <p className="lede">{BRAND.description}</p>

        <section className="hz">
          <header className="hz-head">
            <button className={`layer ${layers.volcanoes ? "on" : ""}`} onClick={() => toggle("volcanoes")} aria-pressed={layers.volcanoes}>
              <i style={{ background: EMBER[3] }} />Volcanoes
            </button>
            <span className="faint mono">Risk index</span>
          </header>
          <ul className="vlist">
            {monitored.map((v) => (
              <VolcanoRow key={v.slug} v={v} hovered={hovered === v.slug} onHover={setHovered} onSelect={selectVolcano} />
            ))}
          </ul>
          <button className="more" onClick={() => setShowAll((s) => !s)} aria-expanded={showAll}>
            {showAll ? "Hide" : "Show"} {others.length} other active volcanoes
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
              <i style={{ background: EMBER[2] }} />Earthquakes
            </button>
            <span className="faint mono">Aftershock outlook</span>
          </header>
          {quakes && (sequences.length ? (
            <ul className="vlist">
              {sequences.map((s) => (
                <SequenceRow key={s.id} s={s} hovered={hovered === `q:${s.id}`} onHover={setHovered} onSelect={selectSequence}
                  tested={quakes?.aftershock.backtest.sequences} />
              ))}
            </ul>
          ) : (
            <div className="hz-empty"><b>No active aftershock sequence</b><span>Shown here after any M6+ in the last 30 days or M7+ in the last year.</span></div>
          ))}
          <Link to="/earthquakes" className="more">All earthquakes since 2018 →</Link>
        </section>

        <section className="hz">
          <header className="hz-head">
            <button className={`layer ${layers.typhoons ? "on" : ""}`} onClick={() => toggle("typhoons")} aria-pressed={layers.typhoons}>
              <i style={{ background: EMBER[4] }} />Typhoons
            </button>
            <span className="faint mono">Sustained wind</span>
          </header>
          {tySum && (storms.length ? (
            <ul className="vlist">
              {storms.map((a) => (
                <StormRow key={a.id} a={a} hovered={hovered === `t:${a.id}`} onHover={setHovered} onSelect={selectStorm} />
              ))}
            </ul>
          ) : (
            <div className="hz-empty">
              <b>No active tropical cyclone</b>
              <span>
                {season ? `${season.storms} storms entered the Philippine area in ${season.year}` : "Checked against GDACS every 3 hours"}
                {season?.latest[0] ? `; the latest, ${season.latest[0].local ?? season.latest[0].name}, on ${shortDate(season.latest[0].start)}.` : "."}
                {" "}Official warnings: PAGASA.
              </span>
            </div>
          ))}
          <Link to="/typhoons" className="more">Typhoon tracks since 1980 →</Link>
        </section>

        <section className="hz">
          <header className="hz-head">
            <button className={`layer ${layers.floods ? "on" : ""}`} onClick={() => toggle("floods")} aria-pressed={layers.floods}>
              <i style={{ background: RAIN_TINT[2] }} />Floods
            </button>
            <span className="faint mono">Rain watch</span>
          </header>
          {watch ? (heavyProvinces.length ? (
            <ul className="vlist">
              {heavyProvinces.slice(0, 3).map((p) => (
                <RainRow key={p.province} p={p} hovered={hovered === `f:${p.province}`} onHover={setHovered} onSelect={selectRain} />
              ))}
            </ul>
          ) : (
            <div className="hz-empty">
              <b>No heavy rain</b>
              <span>No town has had or expects 50 mm or more in a day, from yesterday through the next 2 days. Checked every 6 hours. Official warnings: PAGASA.</span>
            </div>
          )) : (
            <div className="hz-empty"><b>Rain watch unavailable</b><span>Flood maps and history are on the floods page. Official warnings: PAGASA.</span></div>
          )}
          <Link to="/floods" className="more">{heavyProvinces.length > 3 ? `${heavyProvinces.length - 3} more provinces, flood maps and history →` : "Flood maps, history and rain watch →"}</Link>
        </section>

        <p className="panel-credit">{IMAGERY.attribution} · Elevation: AWS Terrain Tiles</p>
      </aside>

      <div className="map-legend glass">
        {layers.volcanoes && (
          <>
            <div className="eyebrow" style={{ marginBottom: 8 }}>Beacon height = volcano risk index</div>
            <div className="legend-ramp">
              {["Low", "Guarded", "Elevated", "High", "Very high"].map((b, i) => (
                <span key={b}><i style={{ background: EMBER[i] }} />{b}</span>
              ))}
            </div>
          </>
        )}
        {layers.quakes && sequences.length > 0 && (
          <>
            <div className="eyebrow" style={{ margin: layers.volcanoes ? "12px 0 8px" : "0 0 8px" }}>Active aftershock sequences</div>
            <div className="legend-ramp">
              <span><i style={{ background: magColor(7.8) }} />Mainshock</span>
              <span><i style={{ background: EMBER[2], borderRadius: "50%", width: 7, height: 7 }} />Aftershocks M3+, newest brightest</span>
            </div>
          </>
        )}
        {layers.typhoons && storms.length > 0 && (
          <>
            <div className="eyebrow" style={{ margin: layers.volcanoes || layers.quakes ? "12px 0 8px" : "0 0 8px" }}>Active storms · track and forecast</div>
            <div className="legend-ramp">
              {([["Storm", 40], ["Typhoon", 80], ["Strong", 110], ["Super", 140]] as const).map(([l, w]) => (
                <span key={l}><i className="line" style={{ background: windColor(w) }} />{l}</span>
              ))}
              <span><i className="line dashed" />Forecast</span>
            </div>
          </>
        )}
        {layers.floods && watch && heavyProvinces.length > 0 && (
          <>
            <div className="eyebrow" style={{ margin: "12px 0 8px" }}>Rain · fallen or forecast, wettest day</div>
            <div className="legend-ramp">
              {([["50 mm heavy", 2], ["100 intense", 3], ["200 torrential", 4]] as const).map(([l, c]) => (
                <span key={l}><i className="rain-swatch" style={{ ["--c" as string]: RAIN_TINT[c] }} />{l}</span>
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
          {v.monitored ? <AlertChip level={v.alert?.level} compact /> : <span className="faint" style={{ fontSize: 12 }}>{v.lastEruption?.year ? `Last eruption ${v.lastEruption.year}` : "No historical eruption"}</span>}
          {v.monitored && <Sparkline values={v.spark} width={64} height={22} tipHead={`Risk index · last ${v.spark.length} days`}
            label={v.spark.length > 1 ? `From ${Math.round(v.spark[0])} to ${Math.round(v.spark[v.spark.length - 1])} over the last ${v.spark.length} days.` : undefined} />}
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
          <span className="faint">{timeAgo(s.time).replace(/^about /, "")}</span>
        </div>
        <div className="vmeta">
          <BadgeChip badge="M" color={magColor(s.mag)} dark={s.mag >= 7} text={s.mag.toFixed(1)}
            tipHead={`Mainshock · M${s.mag.toFixed(1)}`} tip={`${s.place.replace(/, Philippines$/, "")}, ${shortDate(s.time)} at ${Math.round(s.depth)} km depth.`} />
          {weekly.length > 1 && <Sparkline values={weekly} max={Math.max(...weekly)} width={64} height={22} tipHead="Aftershocks per week"
            label={`M3 or larger: ${weekly[0]} in the first week, ${weekly[weekly.length - 1]} in the latest full week.`} />}
          <ValueChip value={fmtPct(s.next7.p_m5)} color={probColor(s.next7.p_m5)} text="M5+" tipHead="Aftershock outlook · 7 days"
            tip={`${fmtPct(s.next7.p_m5)} chance of an M5 or larger aftershock in the next 7 days; ${fmtPct(s.next7.p_m6)} for M6+.${tested ? ` From a model tested on ${tested} Philippine sequences.` : ""}`} />
        </div>
        <span className="vnote" data-tip-head="Aftershocks so far" data-tip={s.aftershocks != null ? `${s.aftershocks.toLocaleString()} of M3 or larger since the mainshock${s.largestAftershock ? `; the largest was M${s.largestAftershock}` : ""}.` : undefined}>
          M{s.mag.toFixed(1)} earthquake on {longDate(s.time)}.{" "}
          {s.lastWeek != null ? (s.lastWeek > 0 ? `Aftershocks continue: ${s.lastWeek} of M3 or larger last week.` : "No M3 or larger aftershock last week.") : "Aftershocks continue."}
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
  const n = p.heavy.length;
  return (
    <li>
      <button className={`vrow has-note ${hovered ? "on" : ""}`} onPointerEnter={() => onHover(key)} onPointerLeave={() => onHover(null)}
        onFocus={() => onHover(key)} onClick={() => onSelect(p)}>
        <div className="vname">
          <span>{p.province}</span>
          <span className="faint">{p.fell ? `fell on ${day}` : `forecast ${day}`}</span>
        </div>
        <div className="vmeta">
          <ValueChip value={`${p.mm} mm`} color={RAIN_TINT[c]} text={RAIN_CLASS[c]} tipHead="Rain in a day"
            tip={`Up to ${p.mm} mm on the wettest day, ${p.fell ? "already fallen" : "still forecast"}. Classes: 30 mm moderate, 50 mm heavy, 100 mm intense, 200 mm torrential. A rain watch, not a flood forecast.`} />
        </div>
        <span className="vnote">
          {n} {n === 1 ? "town has" : "towns have"} 50 mm or more in a day
          {p.prone.length ? `; ${p.prone.length} ${p.prone.length === 1 ? "is" : "are"} flood-prone.` : "."}
        </span>
      </button>
    </li>
  );
}

function StormRow({ a, hovered, onHover, onSelect }: {
  a: ActiveStorm; hovered: boolean; onHover: (k: string | null) => void; onSelect: (a: ActiveStorm) => void;
}) {
  const key = `t:${a.id}`;
  const info = stormInfo(a);
  const color = windColor(info.windKt);
  return (
    <li>
      <button className={`vrow ${hovered ? "on" : ""}`} onPointerEnter={() => onHover(key)} onPointerLeave={() => onHover(null)}
        onFocus={() => onHover(key)} onClick={() => onSelect(a)}>
        <div className="vname">
          <span>{a.name}</span>
          <span className="faint" data-tip-head={info.moving ? "Movement" : undefined}
            data-tip={[info.moving ? `Moving ${info.moving}.` : null, a.alert ? `GDACS ${a.alert.toLowerCase()} alert for expected impact.` : null].filter(Boolean).join(" ") || undefined}>
            {info.heading ? `Heading ${info.heading}` : info.cat?.label ?? "Tropical cyclone"}</span>
        </div>
        <div className="vmeta">
          <BadgeChip badge={info.cat?.code ?? "TC"} color={color} dark={(info.windKt ?? 0) >= 100} text={info.cat?.short ?? "Cyclone"}
            tipHead={info.cat ? info.cat.label : undefined} tip={info.cat ? "PAGASA category, from the storm's sustained wind." : undefined} />
          {info.winds.length > 1 && <Sparkline values={info.winds} max={Math.max(...info.winds)} width={64} height={22} tipHead="Wind along the track"
            label={`From ${Math.round(info.winds[0])} to ${Math.round(info.winds[info.winds.length - 1])} km/h, including the forecast.`} />}
          <ValueChip value={info.windKmh != null ? String(Math.round(info.windKmh)) : "n/a"} color={color} text="km/h"
            tipHead="Sustained wind" tip={info.windKmh != null ? `About ${Math.round(info.windKmh)} km/h near the centre now (GDACS).` : undefined} />
        </div>
      </button>
    </li>
  );
}
