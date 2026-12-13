import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { NavLink, Route, Routes, useLocation } from "react-router-dom";
import { ArticlePage } from "./components/Article";
import { LangSwitch } from "./components/LangSwitch";
import { TooltipLayer } from "./components/Tooltips";
import { BRAND } from "./lib/brand";
import { markNavigated } from "./lib/navMemory";
import { EarthquakesPage } from "./pages/EarthquakesPage";
import { AirPage } from "./pages/AirPage";
import { FloodsPage } from "./pages/FloodsPage";
import { HealthPage } from "./pages/HealthPage";
import { TransportPage } from "./pages/TransportPage";
import { TownPage, TownsIndex } from "./pages/TownPage";
import { WidgetsPage } from "./pages/WidgetsPage";
import { Home } from "./pages/Home";
import { Methodology } from "./pages/Methodology";
import { PlacePage } from "./pages/PlacePage";
import { Privacy } from "./pages/Privacy";
import { TyphoonsPage } from "./pages/TyphoonsPage";
import { VolcanoPage } from "./pages/VolcanoPage";
import { t, tx } from "./lib/i18n";

function Mark() {
  return (
    <svg className="brand-mark" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden>
      <circle cx="12" cy="12" r="7.5" />
      <circle cx="12" cy="12" r="2.2" fill="currentColor" stroke="none" />
      <path d="M12 1.5v4M12 18.5v4M1.5 12h4M18.5 12h4" />
    </svg>
  );
}

const SECTIONS = [
  { to: "/", label: t("Overview"), note: t("Live map of every active hazard"), end: true },
  { to: "/volcano/mayon", label: t("Volcanoes"), note: t("Alert levels and eruption risk index"), match: "/volcano" },
  { to: "/earthquakes", label: t("Earthquakes"), note: t("Aftershock outlooks and shaking estimates") },
  { to: "/typhoons", label: t("Typhoons"), note: t("Active storms and every track since 1980") },
  { to: "/floods", label: t("Floods"), note: t("Flood-prone land, past floods and rain watch") },
  { to: "/air", label: t("Air"), note: t("Haze, fires and volcanic gas") },
  { to: "/health", label: t("Health"), note: t("Hospitals, health centres and the hazards they face") },
  { to: "/transport", label: t("Transport"), note: t("Rail, busway and the stations that flood") },
  { to: "/place", label: t("Area lookup"), note: t("Hazard dossier for any town or point") },
  { to: "/methodology", label: t("Method"), note: t("How each hazard is measured and tested") },
];

export default function App() {
  const loc = useLocation();
  const [menu, setMenu] = useState(false);
  useEffect(() => setMenu(false), [loc.pathname, loc.search]);
  // once the page scrolls, content passes under the top bar: styles.css blurs it there (body.scrolled)
  useEffect(() => {
    const onScroll = () => document.body.classList.toggle("scrolled", window.scrollY > 4);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);
  // The top bar fits itself: the tagline goes first, then the links give way to the menu button.
  // Measured, not guessed from the screen width, because the labels are longer in some languages.
  const bar = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const el = bar.current;
    if (!el) return;
    const sizes = { nav: 0, tag: 0 };
    const fit = () => {
      const nav = el.querySelector<HTMLElement>(".nav"), tag = el.querySelector<HTMLElement>(".brand-tag");
      const name = el.querySelector<HTMLElement>(".brand-name"), lang = el.querySelector<HTMLElement>(".lang-switch");
      if (!nav || !name || !lang) return;
      // hidden pieces measure as zero: keep the last width each had while it was showing
      if (nav.offsetWidth) sizes.nav = nav.scrollWidth;
      if (tag?.offsetWidth) sizes.tag = tag.offsetWidth + 12;
      const cs = getComputedStyle(el);
      const fixed = name.getBoundingClientRect().right - el.getBoundingClientRect().left + parseFloat(cs.paddingRight) + lang.offsetWidth + 44;
      document.body.classList.toggle("nav-compact", window.innerWidth > 720 && window.innerWidth < fixed + sizes.nav);
      document.body.classList.toggle("no-tagline", window.innerWidth < fixed + sizes.nav + sizes.tag);
    };
    fit();
    window.addEventListener("resize", fit);
    document.fonts?.ready.then(() => { document.body.classList.remove("nav-compact", "no-tagline"); fit(); }).catch(() => null);
    return () => window.removeEventListener("resize", fit);
  }, []);
  const firstLoc = useRef(true);
  useEffect(() => { if (firstLoc.current) firstLoc.current = false; else markNavigated(); }, [loc.key]);
  useEffect(() => {
    if (!menu) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setMenu(false); };
    document.addEventListener("keydown", onKey);
    document.body.classList.add("menu-open");
    return () => { document.removeEventListener("keydown", onKey); document.body.classList.remove("menu-open"); };
  }, [menu]);
  return (
    <>
      <header ref={bar} className={`topbar ${menu ? "open" : ""}`}>
        <NavLink to="/" className="brand" aria-label={`${BRAND.name}, ${BRAND.tagline}`}>
          <Mark />
          <span className="brand-name">{BRAND.name}</span>
          <span className="brand-tag">{BRAND.tagline}</span>
        </NavLink>
        <nav className="nav">
          <NavLink to="/" end>{t("Overview")}</NavLink>
          <NavLink to="/volcano/mayon" className={loc.pathname.startsWith("/volcano") ? "active" : ""}>{t("Volcanoes")}</NavLink>
          <NavLink to="/earthquakes">{t("Earthquakes")}</NavLink>
          <NavLink to="/typhoons">{t("Typhoons")}</NavLink>
          <NavLink to="/floods">{t("Floods")}</NavLink>
          <NavLink to="/air">{t("Air")}</NavLink>
          <NavLink to="/health">{t("Health")}</NavLink>
          <NavLink to="/transport">{t("Transport")}</NavLink>
          <NavLink to="/place" className="nav-lookup">{t("⌖ Area lookup")}</NavLink>
          <NavLink to="/methodology">{t("Method")}</NavLink>
        </nav>
        <LangSwitch />
        <button className="nav-toggle" aria-label={menu ? t("Close menu") : t("Open menu")} aria-expanded={menu} aria-controls="mobile-nav"
          onClick={() => setMenu((m) => !m)}>
          <span /><span />
        </button>
      </header>
      {menu && (
        <nav className="mnav" id="mobile-nav" aria-label={t("Sections")}>
          <ol>
            {SECTIONS.map((s, i) => (
              <li key={s.to} style={{ ["--i" as string]: i }}>
                <NavLink to={s.to} end={s.end}
                  className={s.match && loc.pathname.startsWith(s.match) ? "active" : undefined}>
                  <span className="mono">{String(i + 1).padStart(2, "0")}</span>
                  <b>{s.label}</b>
                  <small>{s.note}</small>
                </NavLink>
              </li>
            ))}
          </ol>
          <p className="mnav-note">{t("Independent project. Official advisories: PHIVOLCS and PAGASA.")} <NavLink to="/privacy">{t("Privacy")}</NavLink></p>
        </nav>
      )}
      <TooltipLayer />
      <Routes>
        <Route path="/" element={<Home />} />
        <Route path="/volcano/:slug" element={<VolcanoPage />} />
        <Route path="/earthquakes" element={<EarthquakesPage />} />
        <Route path="/typhoons" element={<TyphoonsPage />} />
        <Route path="/floods" element={<FloodsPage />} />
        <Route path="/air" element={<AirPage />} />
        <Route path="/health" element={<HealthPage />} />
        <Route path="/transport" element={<TransportPage />} />
        <Route path="/place" element={<PlacePage />} />
        <Route path="/town/:slug" element={<TownPage />} />
        <Route path="/towns" element={<TownsIndex />} />
        {/* reading pages: their text is written at build time (scripts/articles.mjs) and shown as it is */}
        {["/provinces", "/province/:slug", "/faults", "/fault/:slug", "/storms", "/typhoon/:slug", "/latest-earthquakes", "/strong-earthquakes", "/earthquake/:slug"]
          .map((p) => <Route key={p} path={p} element={<ArticlePage />} />)}
        <Route path="/widgets" element={<WidgetsPage />} />
        <Route path="/methodology" element={<Methodology />} />
        <Route path="/privacy" element={<Privacy />} />
        <Route path="*" element={<Home />} />
      </Routes>
      {loc.pathname !== "/" && loc.pathname !== "/place" && !loc.pathname.startsWith("/town/") && (
        <footer className="site-footer">
          <p>
            {tx("{brand} is an independent project built on public data from DOST-PHIVOLCS, the Smithsonian Global Volcanism Program, USGS, GEM, NOAA IBTrACS, GDACS, UP NOAH (ODbL), Copernicus/JRC, the Dartmouth Flood Observatory, Open-Meteo, NASA, GeoNames, geoBoundaries, EOX Sentinel-2 cloudless and AWS Terrain Tiles. It is not an official warning service. Follow <phivolcs>PHIVOLCS ↗</phivolcs> and <pagasa>PAGASA ↗</pagasa> for official advisories.",
              { brand: BRAND.name },
              {
                phivolcs: (c) => <a href="https://www.phivolcs.dost.gov.ph" target="_blank" rel="noreferrer">{c}</a>,
                pagasa: (c) => <a href="https://www.pagasa.dost.gov.ph" target="_blank" rel="noreferrer">{c}</a>,
              })}
          </p>
          <p className="footer-links"><NavLink to="/latest-earthquakes">{t("Latest earthquakes")}</NavLink> · <NavLink to="/strong-earthquakes">{t("Strong earthquakes")}</NavLink> · <NavLink to="/faults">{t("Active faults")}</NavLink> · <NavLink to="/storms">{t("Storms by year")}</NavLink> · <NavLink to="/provinces">{t("All provinces")}</NavLink></p>
          <p className="footer-links"><NavLink to="/towns">{t("All towns")}</NavLink> · <NavLink to="/widgets">{t("Hazard cards for your website")}</NavLink> · <NavLink to="/methodology">{t("Methodology")}</NavLink> · <NavLink to="/privacy">{t("Privacy")}</NavLink></p>
        </footer>
      )}
    </>
  );
}
