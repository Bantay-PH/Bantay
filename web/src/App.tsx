import { useEffect, useRef, useState } from "react";
import { NavLink, Route, Routes, useLocation } from "react-router-dom";
import { LangSwitch } from "./components/LangSwitch";
import { TooltipLayer } from "./components/Tooltips";
import { BRAND } from "./lib/brand";
import { markNavigated } from "./lib/navMemory";
import { EarthquakesPage } from "./pages/EarthquakesPage";
import { FloodsPage } from "./pages/FloodsPage";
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
  { to: "/place", label: t("Area lookup"), note: t("Hazard dossier for any town or point") },
  { to: "/methodology", label: t("Method"), note: t("How each hazard is measured and tested") },
];

export default function App() {
  const loc = useLocation();
  const [menu, setMenu] = useState(false);
  useEffect(() => setMenu(false), [loc.pathname, loc.search]);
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
      <header className={`topbar ${menu ? "open" : ""}`}>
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
        <Route path="/place" element={<PlacePage />} />
        <Route path="/methodology" element={<Methodology />} />
        <Route path="/privacy" element={<Privacy />} />
        <Route path="*" element={<Home />} />
      </Routes>
      {loc.pathname !== "/" && loc.pathname !== "/place" && (
        <footer className="site-footer">
          <p>
            {tx("{brand} is an independent project built on public data from DOST-PHIVOLCS, the Smithsonian Global Volcanism Program, USGS, GEM, NOAA IBTrACS, GDACS, UP NOAH (ODbL), Copernicus/JRC, the Dartmouth Flood Observatory, Open-Meteo, NASA, GeoNames, geoBoundaries, EOX Sentinel-2 cloudless and AWS Terrain Tiles. It is not an official warning service. Follow <phivolcs>PHIVOLCS ↗</phivolcs> and <pagasa>PAGASA ↗</pagasa> for official advisories.",
              { brand: BRAND.name },
              {
                phivolcs: (c) => <a href="https://www.phivolcs.dost.gov.ph" target="_blank" rel="noreferrer">{c}</a>,
                pagasa: (c) => <a href="https://www.pagasa.dost.gov.ph" target="_blank" rel="noreferrer">{c}</a>,
              })}
          </p>
          <p className="footer-links"><NavLink to="/methodology">{t("Methodology")}</NavLink> · <NavLink to="/privacy">{t("Privacy")}</NavLink></p>
        </footer>
      )}
    </>
  );
}
