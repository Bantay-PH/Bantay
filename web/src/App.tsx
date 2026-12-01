import { useEffect, useRef, useState } from "react";
import { NavLink, Route, Routes, useLocation } from "react-router-dom";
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
  { to: "/", label: "Overview", note: "Live map of every active hazard", end: true },
  { to: "/volcano/mayon", label: "Volcanoes", note: "Alert levels and eruption risk index", match: "/volcano" },
  { to: "/earthquakes", label: "Earthquakes", note: "Aftershock outlooks and shaking estimates" },
  { to: "/typhoons", label: "Typhoons", note: "Active storms and every track since 1980" },
  { to: "/floods", label: "Floods", note: "Flood-prone land, past floods and rain watch" },
  { to: "/place", label: "Area lookup", note: "Hazard dossier for any town or point" },
  { to: "/methodology", label: "Method", note: "How each hazard is measured and tested" },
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
          <NavLink to="/" end>Overview</NavLink>
          <NavLink to="/volcano/mayon" className={loc.pathname.startsWith("/volcano") ? "active" : ""}>Volcanoes</NavLink>
          <NavLink to="/earthquakes">Earthquakes</NavLink>
          <NavLink to="/typhoons">Typhoons</NavLink>
          <NavLink to="/floods">Floods</NavLink>
          <NavLink to="/place" className="nav-lookup">⌖ Area lookup</NavLink>
          <NavLink to="/methodology">Method</NavLink>
        </nav>
        <button className="nav-toggle" aria-label={menu ? "Close menu" : "Open menu"} aria-expanded={menu} aria-controls="mobile-nav"
          onClick={() => setMenu((m) => !m)}>
          <span /><span />
        </button>
      </header>
      {menu && (
        <nav className="mnav" id="mobile-nav" aria-label="Sections">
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
          <p className="mnav-note">Independent project. Official advisories: PHIVOLCS and PAGASA. <NavLink to="/privacy">Privacy</NavLink></p>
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
            {BRAND.name} is an independent project built on public data from DOST-PHIVOLCS, the Smithsonian Global Volcanism Program,
            USGS, GEM, NOAA IBTrACS, GDACS, UP NOAH (ODbL), Copernicus/JRC, the Dartmouth Flood Observatory, Open-Meteo, NASA, GeoNames,
            geoBoundaries, EOX Sentinel-2 cloudless and AWS Terrain Tiles. It is not an official warning service. Follow{" "}
            <a href="https://www.phivolcs.dost.gov.ph" target="_blank" rel="noreferrer">PHIVOLCS ↗</a> and{" "}
            <a href="https://www.pagasa.dost.gov.ph" target="_blank" rel="noreferrer">PAGASA ↗</a> for official advisories.
          </p>
          <p className="footer-links"><NavLink to="/methodology">Methodology</NavLink> · <NavLink to="/privacy">Privacy</NavLink></p>
        </footer>
      )}
    </>
  );
}
