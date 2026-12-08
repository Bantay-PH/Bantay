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
// Canonical URLs assume the site is served from the root of P.site (BASE_PATH "/").
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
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
const translator = (lang) => (key, vars) => {
  const s = DICT[lang]?.[key] ?? key;
  return vars ? s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m)) : s;
};

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const ld = (o) => `<script type="application/ld+json">${JSON.stringify(o).replace(/</g, "\\u003c")}</script>`;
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

const sitemap = [];
let written = 0;

for (const L of LANGS) {
  const t = translator(L.code);
  const SECTIONS = [["/", t("Overview")], ["/earthquakes", t("Earthquakes")], ["/typhoons", t("Typhoons")], ["/floods", t("Floods")], ["/air", t("Air")], ["/health", t("Health")], ["/transport", t("Transport")],
    ["/place", t("Area lookup")], ["/methodology", t("Methodology")], ["/privacy", t("Privacy")]];
  const fmtYear = (y) => (y < 0 ? t("around {y} BCE", { y: -y }) : y < 1000 ? t("around {y} CE", { y }) : String(y));

  // Readable copy for crawlers and link previews that do not run JavaScript. React replaces the
  // contents of #root when it starts; the block is visually hidden so it never flashes first.
  const prerender = (heading, description, extra) => {
    const nav = SECTIONS.map(([p, l]) => `<a href="${href(L, p)}">${esc(l)}</a>`).join(" · ");
    const list = [...monitored, ...others].map((v) =>
      `<li><a href="${href(L, `/volcano/${v.slug}`)}">${esc(t("{name} Volcano", { name: v.name }))}</a>${v.alert ? ` (${esc(t("Alert Level {level}", { level: v.alert.level }))})` : ""}</li>`).join("");
    return `<main style="position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)">` +
      `<h1>${esc(heading)}</h1><p>${esc(description)}</p>${extra ?? ""}<nav>${nav}</nav>` +
      `<h2>${esc(t("Philippine volcanoes"))}</h2><ul>${list}</ul></main>`;
  };

  const page = ({ path, title, heading, description, extra, data, noindex }) => {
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
      `<meta property="og:image" content="${SITE}${P.image}" />`,
      `<meta property="og:image:width" content="1200" />`,
      `<meta property="og:image:height" content="630" />`,
      `<meta property="og:image:alt" content="${esc(t(P.imageAlt))}" />`,
      `<meta name="twitter:card" content="summary_large_image" />`,
      data ? ld(data) : "",
    ].filter(Boolean).join("\n    ");
    const out = shell
      .replace(/<html lang="[^"]*">/, () => `<html lang="${L.code}">`)
      .replace(/<title>[^<]*<\/title>/, () => `<title>${esc(title)}</title>`)
      .replace(/<meta name="description"[^>]*\/>/, () => tags)
      .replace(`<div id="root"></div>`, () => `<div id="root">${prerender(heading, description, extra)}</div>`);
    if (!out.includes(`<link rel="canonical"`) && !noindex) throw new Error(`route-pages: head not rewritten for ${path}`);
    if (!out.includes(`<div id="root"><main`)) throw new Error(`route-pages: #root not found for ${path}`);
    if (!out.includes(`<html lang="${L.code}">`)) throw new Error(`route-pages: <html lang> not set for ${path}`);
    return out;
  };

  const write = (path, opts, { lastmod } = {}) => {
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
  write("/earthquakes", meta(P.earthquakes), { lastmod: today });
  write("/typhoons", meta(P.typhoons), { lastmod: today });
  write("/floods", meta(P.floods), { lastmod: today });
  write("/air", meta(P.air), { lastmod: today });
  write("/health", meta(P.health));
  write("/transport", meta(P.transport));
  write("/place", meta(P.place));
  write("/methodology", meta(P.methodology));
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
      v.risk?.band && v.monitored && [t("30-day eruption risk index"), `${Math.round(v.risk.score)} (${t(v.risk.band)})`],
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
    }, { lastmod: v.monitored ? today : undefined });
  }
}

writeFileSync(join(dist, "sitemap.xml"),
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
  sitemap.map(({ loc, lastmod }) => `  <url><loc>${loc}</loc>${lastmod ? `<lastmod>${lastmod}</lastmod>` : ""}</url>`).join("\n") +
  "\n</urlset>\n");
writeFileSync(join(dist, "robots.txt"), `User-agent: *\nAllow: /\n\nSitemap: ${SITE}/sitemap.xml\n`);
console.log(`route pages: ${written} written in ${LANGS.length} languages (+ 404.html, sitemap.xml, robots.txt)`);
