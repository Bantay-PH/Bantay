// After `vite build`: give every route its own HTML file, in every language, so static hosts such
// as GitHub Pages serve deep links (/volcano/mayon, /tl/earthquakes, …) as real pages with a 200
// status and no trailing-slash redirect (GitHub Pages serves /earthquakes from earthquakes.html).
// Each page gets its own title, description, canonical URL, links to its other-language versions,
// social preview tags and structured data, plus readable text for crawlers that do not run
// JavaScript. Also writes sitemap.xml and robots.txt. 404.html stays as the fallback for anything
// else (404 status, not indexed).
//
// Languages: English at the root, Tagalog under /tl and Cebuano under /ceb (see src/lib/i18n.tsx).
// Text is written in English here and looked up in src/i18n/<lang>.json, exactly as in the app;
// scripts/i18n-check.mjs extracts the phrases passed to t() in this file too.
// Titles and descriptions live in src/lib/pages.json, shared with the app's document.title.
// The reading pages (provinces, faults, storms, earthquakes) and the extra text on each town's page
// are written by scripts/articles.mjs; the app shows that same HTML (src/components/Article.tsx).
// Canonical URLs assume the site is served from the root of P.site (BASE_PATH "/").
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { prepareArticles, writeArticles, writeOutline } from "./articles.mjs";
import { flushImages, renderPng, sectionSvg, townSvg, volcanoSvg } from "./og-images.mjs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const dist = join(here, "..", "dist");
const P = JSON.parse(readFileSync(join(here, "..", "src", "lib", "pages.json"), "utf8"));
const SITE = P.site;
const BASE = process.env.BASE_PATH ?? "/";
const shell = readFileSync(join(dist, "index.html"), "utf8");
const today = new Date().toISOString().slice(0, 10);

const LANGS = [
  { code: "en", prefix: "", locale: "en_PH" },
  { code: "tl", prefix: "/tl", locale: "tl_PH" },
  { code: "ceb", prefix: "/ceb", locale: "ceb_PH" },
];
const DICT = Object.fromEntries(LANGS.filter((l) => l.code !== "en")
  .map((l) => [l.code, JSON.parse(readFileSync(join(here, "..", "src", "i18n", `${l.code}.json`), "utf8"))]));
// as lookup() in src/lib/i18n.tsx: a key may end in a note for translators (" @shaking") that is never shown
const lookup = (lang, key) => {
  const hit = DICT[lang]?.[key];
  if (hit !== undefined) return hit;
  const at = key.lastIndexOf(" @");
  if (at < 0 || !/^\w+$/.test(key.slice(at + 2))) return key;
  return DICT[lang]?.[key.slice(0, at)] ?? key.slice(0, at);
};
const translator = (lang) => (key, vars) => {
  const s = lookup(lang, key);
  return vars ? s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m)) : s;
};

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const ld = (o) => `<script type="application/ld+json">${JSON.stringify(o).replace(/</g, "\\u003c")}</script>`;
// the eruption risk index band as shown, by its index (the same five steps as the area lookup's ratings)
const bandWord = (t, i) => [t("Very low"), t("Low"), t("Moderate"), t("High"), t("Very high")][Math.max(0, Math.min(4, i ?? 0))];
// as the app shows it (isErupting and riskWord in src/lib/data.ts): "Erupting now" while the catalog lists the latest
// eruption as going on and PHIVOLCS has the volcano at Alert Level 3 or higher (or gives it no level)
const isErupting = (v) => !!v.lastEruption?.ongoing && (v.alert ? v.alert.level >= 3 : true);
const riskWordOf = (t, v) => (isErupting(v) ? t("Erupting now") : bandWord(t, v.risk?.bandIndex));
const ALERT_WORD = ["Normal", "Low-level unrest", "Increased unrest", "Magmatic unrest", "Hazardous eruption imminent", "Hazardous eruption"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const fmtDate = (iso) => { const [y, m, d] = iso.split("-").map(Number); return `${d} ${MONTHS[m - 1]} ${y}`; };
const listJoin = (s, and) => { const p = s.split(/\s*\/\s*/); return p.length < 2 ? s : `${p.slice(0, -1).join(", ")} ${and} ${p.at(-1)}`; };
/** path of a route in a language, as a URL path on the site ("/" stays "/", "/tl" home is "/tl/") */
const sitePath = (L, path) => (path === "/" ? `${L.prefix}/` : `${L.prefix}${path}`);
const href = (L, path) => (BASE.replace(/\/$/, "") + sitePath(L, path)) || "/";

const volcanoes = JSON.parse(readFileSync(join(dist, "data", "volcanoes.json"), "utf8"));
const monitored = volcanoes.filter((v) => v.monitored)
  .sort((a, b) => (b.alert?.level ?? 0) - (a.alert?.level ?? 0) || a.name.localeCompare(b.name));
const others = volcanoes.filter((v) => !v.monitored).sort((a, b) => a.name.localeCompare(b.name));

// ------------------------------------------------------------------ towns
// One page per city and municipality (/town/<slug>, addresses fixed in data/admin/slugs.json by
// pipeline/towns.py). Only slow-changing data goes into these pages, so they stay byte-for-byte the
// same between the 3-hourly data deploys and are not uploaded again each time.
const readData = (p) => JSON.parse(readFileSync(join(dist, "data", p), "utf8"));
const slugOf = Object.fromEntries(Object.entries(readData("admin/slugs.json").slugs).map(([s, id]) => [id, s]));
const towns = readData("admin/munis.json").rows.map(([id, name, province, lat, lon, _areaKm2, _bbox, flood100, flood5, surge4, landslide, debris]) =>
  ({ id, name, province: province ?? "", lat, lon, flood100, flood5, surge4, landslide, debris, slug: slugOf[id] }))
  .filter((m) => m.slug && m.lat != null);
const provinceName = (p) => (p.startsWith("NCR") ? "Metro Manila" : p);
const nameCount = {};
for (const m of towns) nameCount[m.name] = (nameCount[m.name] ?? 0) + 1;
// as people write and search them: "City of Marikina" -> "Marikina City"
const plainName = (n) => n.replace(/^City of (.+)$/, "$1 City");
const townLabel = (m) => (nameCount[m.name] > 1 && m.province ? `${plainName(m.name)}, ${provinceName(m.province)}` : plainName(m.name));
const tri = (x) => (x ? { low: x[0], med: x[1], high: x[2] } : null);
// the area lookup's scales (floodLevelFrom and slideLevelFrom in src/lib/hazards.ts)
const floodLevel = (f100, f5, surge) => {
  let l = 0;
  if (f100) l = f100.med >= 0.45 ? 4 : f100.med >= 0.25 ? 3 : f100.med >= 0.15 ? 2 : f100.med >= 0.03 || f100.low >= 0.08 ? 1 : 0;
  if (f5) l = Math.max(l, f5.med >= 0.35 ? 4 : f5.med >= 0.2 ? 3 : f5.med >= 0.08 ? 2 : 0);
  if (surge) l = Math.max(l, surge.med >= 0.4 ? 4 : surge.med >= 0.15 ? 3 : surge.low >= 0.05 ? 2 : surge.low > 0.01 ? 1 : 0);
  return l;
};
const slideLevel = (s) => (!s ? null : s.high >= 0.35 || s.med >= 0.75 ? 4 : s.med >= 0.4 || s.high >= 0.15 ? 3 : s.med >= 0.15 ? 2 : s.low >= 0.03 ? 1 : 0);
const kmBetween = (a, b, c, d) => {
  const r = Math.PI / 180, h = Math.sin(((c - a) * r) / 2) ** 2 + Math.cos(a * r) * Math.cos(c * r) * Math.sin(((d - b) * r) / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(h));
};
const segKm = (lat, lon, a, b) => {
  const k = Math.cos((lat * Math.PI) / 180) * 111.32;
  const ax = (a[0] - lon) * k, ay = (a[1] - lat) * 110.57, bx = (b[0] - lon) * k, by = (b[1] - lat) * 110.57;
  const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy, f = L > 0 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L)) : 0;
  return Math.hypot(ax + f * dx, ay + f * dy);
};
const faults = readData("faults.geojson").features.filter((f) => f.geometry?.type === "LineString");
// typhoons: the area lookup's count (stormPassesNear in src/lib/hazards.ts): storms whose track came within
// the summary's radius at typhoon strength (64 kt or more), per decade of the record
const tySummary = readData("typhoons/summary.json");
const storms = readData("typhoons/tracks.json").storms;
const [tyY0, tyY1] = tySummary.years.split("–").map(Number);
const tyYears = tyY1 - tyY0 + 1;
const typhoonCount = (lat, lon) => {
  const k = Math.cos((lat * Math.PI) / 180) * 111.32;
  let n = 0;
  for (const st of storms) {
    if (st.maxWind != null && st.maxWind < 64) continue;
    let best = { km: Infinity, wind: 0 };
    for (let i = 0; i < st.lat.length - 1; i++) {
      const ax = (st.lon[i] - lon) * k, ay = (st.lat[i] - lat) * 110.57, bx = (st.lon[i + 1] - lon) * k, by = (st.lat[i + 1] - lat) * 110.57;
      const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy, f = L > 0 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L)) : 0;
      const km = Math.hypot(ax + f * dx, ay + f * dy);
      if (km < best.km) {
        const w0 = st.w[i] ?? st.w[i + 1] ?? 0, w1 = st.w[i + 1] ?? w0;
        best = { km, wind: w0 + f * (w1 - w0) };
      }
    }
    if (best.km <= tySummary.radiusKm && best.wind >= 64) n++;
  }
  return n;
};
// strong shaking: the area lookup's count (shakingAt in src/lib/hazards.ts, with mmi() from src/lib/shaking.ts):
// earthquakes since 1901 estimated to have shaken the place at intensity VI or more (5.5 before rounding).
// prepareArticles() counts them for each town while it lists the earthquakes that shook the town hardest.
const quakeHistory = readData("quakes/history.json");
const IPE = { c1: 12.27, c2: 2.27, c3: 0.1304, c4: -1.3, c5: -0.000707, c6: 1.95, c7: -0.577, h: 14 };
const THETAS = Array.from({ length: 16 }, (_, i) => ((i + 0.5) / 16) * (Math.PI / 2));
const effectiveKm = (mag, epiKm) => {
  const a = 10 ** (-3.22 + 0.69 * mag) / 2;
  if (a < 1) return epiKm;
  let s = 0;
  for (const th of THETAS) {
    const along = epiKm * Math.cos(th), across = epiKm * Math.sin(th);
    s += along <= a ? across : Math.hypot(along - a, across);
  }
  return s / THETAS.length;
};
const mmi = (mag, epiKm, depthKm) => {
  const r = effectiveKm(mag, epiKm), d = Math.sqrt(r * r + depthKm * depthKm), R = Math.sqrt(d * d + IPE.h * IPE.h);
  const lr = Math.log10(R), B = Math.max(0, Math.log10(R / 50));
  const v = IPE.c1 + IPE.c2 * (mag - 6) + IPE.c3 * (mag - 6) ** 2 + IPE.c4 * lr + IPE.c5 * R + IPE.c6 * B + IPE.c7 * mag * lr;
  return Math.max(1, Math.min(10, v));
};
// nearest active fault with no search box, as the area lookup measures it (the town pages only name
// a fault within about 3 degrees)
const faultKm = (lat, lon) => {
  let best = Infinity;
  for (const f of faults) {
    const c = f.geometry.coordinates;
    for (let i = 0; i < c.length - 1; i++) best = Math.min(best, segKm(lat, lon, c[i], c[i + 1]));
  }
  return best;
};
const health = readData("health/facilities.json");
const HF = Object.fromEntries(health.fields.map((f, i) => [f, i]));
const facilities = health.rows.map((r) => ({ name: r[HF.name], kind: health.kinds[r[HF.kind]], level: r[HF.level], lat: r[HF.lat], lon: r[HF.lon],
  muni: r[HF.muni], approx: !!r[HF.approx], flood5: r[HF.flood5] }));
const admitting = facilities.filter((f) => (f.kind === "hospital" || f.kind === "infirmary") && !f.approx);
const net = readData("transport/network.json");
const townLastmod = [health.generatedAt, net.generatedAt].filter(Boolean).sort().at(-1)?.slice(0, 10);
const townFacts = new Map(towns.map((m) => {
  const flood = m.flood100 ? floodLevel(tri(m.flood100), tri(m.flood5), tri(m.surge4)) : null;
  let slide = slideLevel(tri(m.landslide));
  if (slide != null && m.debris && m.debris[2] >= 0.05) slide = Math.max(slide, 2);
  let fault = null;
  for (const f of faults) {
    const c = f.geometry.coordinates;
    if (Math.abs(c[0][1] - m.lat) > 3 || Math.abs(c[0][0] - m.lon) > 3) continue;
    for (let i = 0; i < c.length - 1; i++) {
      const d = segKm(m.lat, m.lon, c[i], c[i + 1]);
      if (!fault || d < fault.km) fault = { name: f.properties.name, km: d };
    }
  }
  const tyN = typhoonCount(m.lat, m.lon);
  const ty = (tyN / tyYears) * 10;
  const volcano = volcanoes.map((v) => ({ v, km: kmBetween(m.lat, m.lon, v.lat, v.lon) })).sort((a, b) => a.km - b.km)[0];
  const here = admitting.filter((f) => f.muni === m.id);
  const l3 = admitting.filter((f) => f.kind === "hospital" && f.level === 3).map((f) => ({ f, km: kmBetween(m.lat, m.lon, f.lat, f.lon) })).sort((a, b) => a.km - b.km)[0];
  const stations = net.stations.filter((s) => s.muni === m.id).map((s) => s.name);
  const nearby = towns.filter((o) => o.id !== m.id && provinceName(o.province) === provinceName(m.province)) // Metro Manila's districts count as one
    .map((o) => ({ o, km: kmBetween(m.lat, m.lon, o.lat, o.lon) })).sort((a, b) => a.km - b.km).slice(0, 12).map((x) => x.o);
  return [m.id, { flood, slide, fault, ty, tyN, volcanoKm: volcano?.km ?? null, volcano: volcano && volcano.km <= 60 ? volcano : null,
    hospitals: here.length, wet: here.filter((f) => (f.flood5 ?? 0) >= 3).length, l3, stations, nearby }];
}));

const A = prepareArticles({ readData, towns, townFacts, faults, storms, quakeHistory, volcanoes, kmBetween, segKm, mmi, provinceName, plainName,
  outline: JSON.parse(readFileSync(join(here, "og-outline.json"), "utf8")) });
A.townFacts = townFacts;
writeOutline(A, dist);
const articleCounts = {};

const sitemap = [];
let written = 0;

for (const L of LANGS) {
  const t = translator(L.code);
  const SECTIONS = [["/", t("Overview")], ["/earthquakes", t("Earthquakes")], ["/typhoons", t("Typhoons")], ["/floods", t("Floods")], ["/air", t("Air")], ["/health", t("Health")], ["/transport", t("Transport")],
    ["/place", t("Area lookup")], ["/towns", t("All towns")], ["/provinces", t("All provinces")], ["/latest-earthquakes", t("Latest earthquakes")],
    ["/strong-earthquakes", t("Strong earthquakes")], ["/faults", t("Active faults")], ["/storms", t("Storms by year")], ["/methodology", t("Methodology")], ["/privacy", t("Privacy")]];
  const fmtYear = (y) => (y < 0 ? t("around {y} BCE", { y: -y }) : y < 1000 ? t("around {y} CE", { y }) : String(y));

  // Readable copy for crawlers and link previews that do not run JavaScript. React replaces the
  // contents of #root when it starts; the block is visually hidden so it never flashes first.
  // The part in <article data-article> is the page's own text: the app keeps it and shows it on the
  // reading pages and in a town's dossier (src/lib/article.ts), so it is not lost when React starts.
  const prerender = (heading, description, extra, article, lede) => {
    const nav = SECTIONS.map(([p, l]) => `<a href="${href(L, p)}">${esc(l)}</a>`).join(" · ");
    const list = [...monitored, ...others].map((v) =>
      `<li><a href="${href(L, `/volcano/${v.slug}`)}">${esc(t("{name} Volcano", { name: v.name }))}</a>${v.alert ? ` (${esc(t("Alert Level {level}", { level: v.alert.level }))})` : ""}</li>`).join("");
    return `<main style="position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)">` +
      `<article data-article>${article ?? `<header data-head><h1>${esc(heading)}</h1><p>${esc(lede ?? description)}</p></header><div data-more>${extra ?? ""}</div>`}</article><nav>${nav}</nav>` +
      `<h2>${esc(t("Philippine volcanoes"))}</h2><ul>${list}</ul></main>`;
  };

  const page = ({ path, title, heading, description, lede, extra, article, data, noindex, image }) => {
    const url = SITE + sitePath(L, path);
    const tags = [
      `<meta name="description" content="${esc(description)}" />`,
      noindex ? `<meta name="robots" content="noindex" />` : `<link rel="canonical" href="${url}" />`,
      // the same page in each language, so search engines show the right one
      ...(noindex ? [] : [...LANGS.map((o) => `<link rel="alternate" hreflang="${o.code}" href="${SITE + sitePath(o, path)}" />`),
        `<link rel="alternate" hreflang="x-default" href="${SITE + sitePath(LANGS[0], path)}" />`]),
      `<meta property="og:site_name" content="BANTAY" />`,
      `<meta property="og:type" content="website" />`,
      `<meta property="og:locale" content="${L.locale}" />`,
      `<meta property="og:title" content="${esc(title)}" />`,
      `<meta property="og:description" content="${esc(description)}" />`,
      noindex ? "" : `<meta property="og:url" content="${url}" />`,
      `<meta property="og:image" content="${SITE}${image?.path ?? P.image}" />`,
      `<meta property="og:image:width" content="1200" />`,
      `<meta property="og:image:height" content="630" />`,
      `<meta property="og:image:alt" content="${esc(image?.alt ?? t(P.imageAlt))}" />`,
      `<meta name="twitter:card" content="summary_large_image" />`,
      data ? ld(data) : "",
    ].filter(Boolean).join("\n    ");
    const out = shell
      .replace(/<html lang="[^"]*">/, () => `<html lang="${L.code}">`)
      .replace(/<title>[^<]*<\/title>/, () => `<title>${esc(title)}</title>`)
      .replace(/<meta name="description"[^>]*\/>/, () => tags)
      .replace(`<div id="root"></div>`, () => `<div id="root">${prerender(heading, description, extra, article, lede)}</div>`);
    if (!out.includes(`<link rel="canonical"`) && !noindex) throw new Error(`route-pages: head not rewritten for ${path}`);
    if (!out.includes(`<div id="root"><main`)) throw new Error(`route-pages: #root not found for ${path}`);
    if (!out.includes(`<html lang="${L.code}">`)) throw new Error(`route-pages: <html lang> not set for ${path}`);
    return out;
  };

  /** where a page's share image goes: /og/<lang>/<path>.png ("/" -> /og/<lang>/home.png) */
  const imagePath = (path) => `/og${L.prefix}${path === "/" ? "/home" : path}.png`;
  const write = (path, opts, { lastmod, svg } = {}) => {
    if (svg) {
      const img = imagePath(path);
      renderPng(svg, join(dist, img.slice(1)));
      opts = { ...opts, image: { path: img, alt: opts.imageAlt ?? opts.title } };
    }
    // "/" -> index.html (or <lang>/index.html); "/earthquakes" -> earthquakes.html (or <lang>/earthquakes.html)
    const rel = path === "/" ? "index.html" : `${path.slice(1)}.html`;
    const file = join(dist, L.prefix.slice(1), rel);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, page({ path, ...opts }));
    sitemap.push({ loc: SITE + sitePath(L, path), lastmod });
    written++;
  };
  const meta = (m) => ({ title: t(m.title), heading: t(m.heading), description: t(m.description) });

  // Home, the fallback page and the section pages.
  write("/", { ...meta(P.home), data: {
    "@context": "https://schema.org", "@type": "WebSite", name: "BANTAY", alternateName: "BANTAY Philippine Hazard Watch",
    url: SITE + sitePath(L, "/"), description: t(P.home.description), inLanguage: L.code === "en" ? "en-PH" : L.code,
  } }, { lastmod: today });
  if (L.code === "en") writeFileSync(join(dist, "404.html"), page({ path: "/", ...meta(P.home), noindex: true })); // fallback for any other path
  // a section's share image: its name, its heading and a line from its description
  const shareUrl = (path) => `bantayph.app${sitePath(L, path)}`.replace(/\/$/, "");
  const firstSentence = (d) => d.split(/(?<=\.)\s/)[0];
  const section = (path, key, label, lastmod) => write(path, meta(P[key]), {
    lastmod, svg: sectionSvg({ eyebrow: label, title: t(P[key].heading), line: firstSentence(t(P[key].description)), url: shareUrl(path) }) });
  section("/earthquakes", "earthquakes", t("Earthquakes"), today);
  section("/typhoons", "typhoons", t("Typhoons"), today);
  section("/floods", "floods", t("Floods"), today);
  section("/air", "air", t("Air"), today);
  section("/health", "health", t("Health"));
  section("/transport", "transport", t("Transport"));
  section("/place", "place", t("Area lookup"));
  section("/methodology", "methodology", t("Methodology"));
  section("/widgets", "widgets", t("For websites"));
  write("/privacy", meta(P.privacy));

  // One page per volcano; monitored ones carry the current PHIVOLCS alert level, refreshed on
  // every deploy (the data job redeploys the site every few hours).
  for (const v of volcanoes) {
    const path = `/volcano/${v.slug}`;
    const where = listJoin(v.province || v.region, t("and"));
    const type = t(v.type.replace(/\(es\)$/, "")).toLowerCase();
    const elevation = v.elevation.toLocaleString("en");
    const description = v.monitored && v.alert
      ? t("{name} Volcano in {where} is at PHIVOLCS Alert Level {level} as of {date}. See its 30-day eruption risk index, the latest monitoring signals and its eruption history.",
          { name: v.name, where, level: v.alert.level, date: fmtDate(v.alert.date) })
      : v.lastEruption?.year != null
        ? t("{name} Volcano ({type}, {elevation} m) in {where}, last eruption {year}. Eruption history, geology and long-term eruption risk.",
            { name: v.name, type, elevation, where, year: fmtYear(v.lastEruption.year) })
        : t("{name} Volcano ({type}, {elevation} m) in {where}, no dated eruption. Eruption history, geology and long-term eruption risk.",
            { name: v.name, type, elevation, where });
    const facts = [
      [t("Location"), `${where}${v.region && v.region !== v.province ? `, ${v.region}` : ""}, ${t("Philippines")}`],
      [t("Type"), type], [t("Elevation"), `${elevation} m`],
      v.alert && [t("PHIVOLCS alert level"), `${v.alert.level}${v.alert.status ? ` (${v.alert.status})` : ""}, ${fmtDate(v.alert.date)}`],
      v.risk?.band && v.monitored && [t("30-day eruption risk index"), `${Math.round(v.risk.score)} (${riskWordOf(t, v)})`],
      [t("Last eruption"), v.lastEruption?.year != null ? fmtYear(v.lastEruption.year) : t("none dated")],
    ].filter(Boolean);
    const extra = `<dl>${facts.map(([k, val]) => `<dt>${esc(k)}</dt><dd>${esc(val)}</dd>`).join("")}</dl>`;
    const name = t("{name} Volcano", { name: v.name });
    write(path, {
      title: t(v.monitored ? P.volcano.title : P.volcano.titleOther, { name: v.name }),
      heading: name, description, extra,
      data: {
        "@context": "https://schema.org", "@type": "Volcano", name, url: SITE + sitePath(L, path), description,
        geo: { "@type": "GeoCoordinates", latitude: v.lat, longitude: v.lon, elevation: v.elevation },
        containedInPlace: { "@type": "AdministrativeArea", name: where, containedInPlace: { "@type": "Country", name: "Philippines" } },
      },
    }, { lastmod: v.monitored ? today : undefined, svg: volcanoSvg({
      name, where, url: shareUrl(path), lat: v.lat, lon: v.lon,
      alert: v.monitored && v.alert ? v.alert.level : null, alertLabel: t("PHIVOLCS alert level"),
      statusWord: v.alert ? t(ALERT_WORD[v.alert.level] ?? "") : "",
      risk: v.monitored && v.risk?.band ? v.risk.score : null, riskLabel: t("30-day eruption risk index"), riskWord: v.risk?.band ? riskWordOf(t, v) : "",
      note: `${t("Last eruption")}: ${v.lastEruption?.year != null ? fmtYear(v.lastEruption.year) : t("none dated")}`,
    }) });
  }

  // The reading pages: provinces, active faults, storms and strong earthquakes (scripts/articles.mjs).
  const LEVEL = [t("Very low"), t("Low"), t("Moderate"), t("High"), t("Very high")];
  const pct = (x) => `${Math.round(x * 100)}%`;
  const kmText = (x) => (x < 10 ? x.toFixed(1) : String(Math.round(x)));
  const art = writeArticles(A, { L, t, esc, href, asset: (p) => BASE.replace(/\/$/, "") + p, write, P, SITE, sitePath, LEVEL, kmText, pct, fmtDate, today, townLastmod,
    shareUrl, sectionSvg, firstSentence, listJoin });
  Object.assign(articleCounts, art.counts);

  // Every city and municipality, and an index of them by province.
  const byProvince = new Map();
  for (const m of towns) {
    const p = provinceName(m.province);
    byProvince.set(p, [...(byProvince.get(p) ?? []), m]);
  }
  for (const m of towns) {
    const f = townFacts.get(m.id);
    const label = townLabel(m), province = provinceName(m.province);
    const parts = [];
    if (f.flood != null) {
      parts.push(t("Flood risk: {level}.", { level: LEVEL[f.flood] }));
      parts.push(t("{pct} of its land floods 0.5 m or more in a 100-year rain.", { pct: pct(m.flood100[1]) }));
      if (m.surge4 && m.surge4[0] >= 0.02) parts.push(t("{pct} of its land is in the storm surge zone.", { pct: pct(m.surge4[0]) }));
    } else parts.push(t("Flood risk: not mapped."));
    if (f.slide != null) parts.push(t("Landslide risk: {level}.", { level: LEVEL[f.slide] }));
    parts.push(t("About {n} typhoons a decade pass within 100 km.", { n: f.ty.toFixed(1) }));
    if (f.fault) parts.push(f.fault.name ? t("Nearest active fault: {fault}, {km} km away.", { fault: f.fault.name, km: kmText(f.fault.km) })
      : t("Nearest active fault: {km} km away.", { km: kmText(f.fault.km) })); // the fault map names most faults, not all
    if (f.volcano) parts.push(t("Nearest active volcano: {name}, {km} km away.", { name: f.volcano.v.name, km: kmText(f.volcano.km) }));
    // what the dossier's ratings do not already say: these stay on the page, under the ratings
    const local = [];
    if (f.hospitals) {
      local.push(t("Hospitals and infirmaries mapped here: {n}.", { n: f.hospitals }));
      if (f.wet) local.push(t("Of these, {wet} stand where even a 5-year rain floods the land around them.", { wet: f.wet }));
    } else local.push(t("No hospital is mapped here yet."));
    if (f.l3) local.push(t("Nearest level 3 hospital: {name}, {km} km away.", { name: f.l3.f.name, km: kmText(f.l3.km) }));
    if (f.stations.length) local.push(t("Rail and busway stations: {list}.", { list: f.stations.join(", ") }));
    const description = t("{town}, {province}. {facts}", { town: plainName(m.name), province, facts: parts.slice(0, 3).join(" ") });
    const links = [
      f.nearby.length ? `<section><h2>${esc(t("More towns in {province}", { province }))}</h2><ul class="art-list towns">${f.nearby.map((o) =>
        `<li><a href="${href(L, `/town/${o.slug}`)}">${esc(plainName(o.name))}</a></li>`).join("")}</ul></section>` : "",
      `<nav class="art-more"><a href="${href(L, `/health?town=${m.id}`)}">${esc(t("Hospitals and health centres on the map →"))}</a>` +
        `<a href="${href(L, "/towns")}">${esc(t("All cities and municipalities →"))}</a></nav>`,
    ].join("");
    write(`/town/${m.slug}`, {
      title: t(P.town.title, { town: label }),
      heading: t("{town}: hazard profile", { town: label }),
      description,
      lede: t("{town}, {province}. {facts}", { town: plainName(m.name), province, facts: parts.join(" ") }),
      extra: `<p>${esc(local.join(" "))}</p>${art.townMore(m, f, province)}${links}`,
      data: {
        "@context": "https://schema.org", "@type": "AdministrativeArea", name: label, url: SITE + sitePath(L, `/town/${m.slug}`), description,
        geo: { "@type": "GeoCoordinates", latitude: m.lat, longitude: m.lon },
        containedInPlace: { "@type": "AdministrativeArea", name: province, containedInPlace: { "@type": "Country", name: "Philippines" } },
      },
      imageAlt: t("Hazard card for {town}: flood and landslide ratings, typhoons, the nearest active fault and where it is.", { town: label }),
    }, { lastmod: townLastmod, svg: townSvg({
      name: label.split(", ")[0], province, url: shareUrl(`/town/${m.slug}`), lat: m.lat, lon: m.lon,
      flood: f.flood, slide: f.slide, levelWord: LEVEL,
      labels: { flood: t("Flooding"), slide: t("Landslide"), notMapped: t("not mapped") },
      stats: [
        { value: f.ty.toFixed(1), label: t("typhoons a decade pass within 100 km") },
        f.fault ? { value: `${kmText(f.fault.km)} km`, label: f.fault.name ? t("to the nearest active fault, {fault}", { fault: f.fault.name }) : t("to the nearest active fault") } : null,
      ].filter(Boolean),
    }) });
  }
  write("/towns", {
    ...meta(P.towns),
    extra: [...byProvince.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([p, ms]) =>
      `<h2>${A.provSlug.has(p) ? `<a href="${href(L, `/province/${A.provSlug.get(p)}`)}">${esc(p)}</a>` : esc(p)}</h2><ul>${ms.sort((a, b) => a.name.localeCompare(b.name)).map((m) => `<li><a href="${href(L, `/town/${m.slug}`)}">${esc(plainName(m.name))}</a></li>`).join("")}</ul>`).join(""),
  }, { lastmod: townLastmod, svg: sectionSvg({ eyebrow: t("Cities and municipalities"), title: t(P.towns.heading), line: firstSentence(t(P.towns.description)), url: shareUrl("/towns") }) });
}

// ------------------------------------------------------------------ embeddable hazard cards
// /embed?town=<slug>&lang=tl&theme=light, or ?volcano=<slug>: a small standalone page (no app, no tracking,
// nothing loaded from other sites) that other websites put in an iframe. The town figures are the same
// as the town pages'; a volcano card reads the live alert data. /widgets builds the code to paste.
const embedStrings = {};
for (const L of LANGS) {
  const t = translator(L.code);
  embedStrings[L.code] = {
    tag: t("Hazard card"), flood: t("Flood risk"), slide: t("Landslide risk"), notMapped: t("not mapped"),
    levels: [t("Very low"), t("Low"), t("Moderate"), t("High"), t("Very high")],
    ty: t("typhoons a decade pass within 100 km"), fault: t("to the nearest active fault"),
    hospitals: t("{wet} of {n} hospitals here flood even in a 5-year rain"), profile: t("Full hazard profile →"),
    volcano: t("{name} Volcano"), alertLabel: t("PHIVOLCS alert level"), riskShort: t("Eruption risk"), erupting: t("Erupting now"),
    alerts: ["Normal", "Low-level unrest", "Increased unrest", "Magmatic unrest", "Hazardous eruption imminent", "Hazardous eruption"].map((w) => t(w)),
    asOf: t("as of {date}"), notMonitored: t("Not monitored by PHIVOLCS with an alert level."), notFound: t("No hazard card at this address."),
    linkTown: t("{town}: flood, landslide, typhoon and earthquake risk"), linkVolcano: t("{name} Volcano: alert level and eruption risk"),
    source: t("Data: PHIVOLCS, UP NOAH, OpenStreetMap"),
  };
}
mkdirSync(join(dist, "data", "embed"), { recursive: true });
const embedTowns = {};
for (const m of towns) {
  const f = townFacts.get(m.id);
  embedTowns[m.slug] = [plainName(m.name), provinceName(m.province), f.flood, f.slide, Math.round(f.ty * 10) / 10,
    f.fault ? Math.round(f.fault.km * 10) / 10 : null, f.fault?.name ?? null, f.hospitals, f.wet];
}
writeFileSync(join(dist, "data", "embed", "towns.json"), JSON.stringify({
  fields: ["name", "province", "flood", "slide", "typhoonsPerDecade", "faultKm", "fault", "hospitals", "hospitalsFloodOften"], towns: embedTowns }));
writeFileSync(join(dist, "data", "embed", "strings.json"), JSON.stringify(embedStrings));
writeFileSync(join(dist, "embed.html"), readFileSync(join(here, "embed.html"), "utf8").replace("__STRINGS__", () => JSON.stringify(embedStrings)));

// ------------------------------------------------------------------ national benchmarks
// Every town's figure for each hazard, sorted, so the area lookup can say where a place stands among all
// cities and municipalities ("more typhoons than 90% of Philippine towns"; src/lib/benchmarks.ts). The
// figures are the area lookup's own: typhoons counted as above, strong shaking as shakingAt counts it, the
// UP NOAH shares from munis.json (a town without a map is left out of that list), distances in km.
// Built from slow-changing data, so the file stays the same between data deploys.
const sortedOf = (xs) => xs.filter((x) => x != null && Number.isFinite(x)).sort((a, b) => a - b);
const km1 = (x) => Math.round(x * 10) / 10;
const benchmarks = {
  note: "sorted per-town values behind the area lookup's national comparison; see scripts/route-pages.mjs",
  towns: towns.length, typhoonYears: tyYears,
  typhoons: sortedOf(towns.map((m) => townFacts.get(m.id).tyN)),
  shaking: sortedOf(towns.map((m) => A.town.get(m.id).strong)),
  fault: sortedOf(towns.map((m) => km1(faultKm(m.lat, m.lon)))),
  volcano: sortedOf(towns.map((m) => { const k = townFacts.get(m.id).volcanoKm; return k == null ? null : km1(k); })),
  flood100: sortedOf(towns.map((m) => m.flood100?.[1])),
  flood5: sortedOf(towns.map((m) => m.flood5?.[1])),
  surge: sortedOf(towns.map((m) => m.surge4?.[0])),
  landslide: sortedOf(towns.map((m) => m.landslide?.[0])),
};
writeFileSync(join(dist, "data", "benchmarks.json"), JSON.stringify(benchmarks));

const img = await flushImages();
writeFileSync(join(dist, "sitemap.xml"),
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
  sitemap.map(({ loc, lastmod }) => `  <url><loc>${loc}</loc>${lastmod ? `<lastmod>${lastmod}</lastmod>` : ""}</url>`).join("\n") +
  "\n</urlset>\n");
writeFileSync(join(dist, "robots.txt"), `User-agent: *\nAllow: /\n\nSitemap: ${SITE}/sitemap.xml\n`);
console.log(`reading pages per language: ${Object.entries(articleCounts).map(([k, n]) => `${n} ${k}`).join(", ")}`);
console.log(`route pages: ${written} written in ${LANGS.length} languages (+ 404.html, sitemap.xml, robots.txt); share images: ${img.made} drawn, ${img.copied} from the cache, ${img.pruned} old ones dropped`);
