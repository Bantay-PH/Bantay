// After `vite build`: give every route its own HTML file so static hosts such as GitHub Pages
// serve deep links (/volcano/mayon, /earthquakes, …) as real pages with a 200 status and no
// trailing-slash redirect (GitHub Pages serves /earthquakes from earthquakes.html). Each page
// gets its own title, description, canonical URL, social preview tags and structured data,
// plus readable text for crawlers that do not run JavaScript. Also writes sitemap.xml and
// robots.txt. 404.html stays as the fallback for anything else (404 status, not indexed).
//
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

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const ld = (o) => `<script type="application/ld+json">${JSON.stringify(o).replace(/</g, "\\u003c")}</script>`;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const fmtDate = (iso) => { const [y, m, d] = iso.split("-").map(Number); return `${d} ${MONTHS[m - 1]} ${y}`; };
const fmtYear = (y) => (y < 0 ? `around ${-y} BCE` : y < 1000 ? `around ${y} CE` : String(y));
const listJoin = (s) => { const p = s.split(/\s*\/\s*/); return p.length < 2 ? s : `${p.slice(0, -1).join(", ")} and ${p.at(-1)}`; };
const href = (path) => (BASE + path.replace(/^\//, "")).replace(/\/+$/, "") || "/";

const volcanoes = JSON.parse(readFileSync(join(dist, "data", "volcanoes.json"), "utf8"));
const monitored = volcanoes.filter((v) => v.monitored)
  .sort((a, b) => (b.alert?.level ?? 0) - (a.alert?.level ?? 0) || a.name.localeCompare(b.name));
const others = volcanoes.filter((v) => !v.monitored).sort((a, b) => a.name.localeCompare(b.name));

const SECTIONS = [["/", "Overview"], ["/earthquakes", "Earthquakes"], ["/typhoons", "Typhoons"], ["/floods", "Floods"],
  ["/place", "Area lookup"], ["/methodology", "Methodology"], ["/privacy", "Privacy"]];

// Readable copy for crawlers and link previews that do not run JavaScript. React replaces the
// contents of #root when it starts; the block is visually hidden so it never flashes first.
function prerender(heading, description, extra) {
  const nav = SECTIONS.map(([p, l]) => `<a href="${href(p)}">${esc(l)}</a>`).join(" · ");
  const list = [...monitored, ...others].map((v) =>
    `<li><a href="${href(`/volcano/${v.slug}`)}">${esc(v.name)} Volcano</a>${v.alert ? ` (Alert Level ${v.alert.level})` : ""}</li>`).join("");
  return `<main style="position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)">` +
    `<h1>${esc(heading)}</h1><p>${esc(description)}</p>${extra ?? ""}<nav>${nav}</nav>` +
    `<h2>Philippine volcanoes</h2><ul>${list}</ul></main>`;
}

function page({ path, title, heading, description, extra, data, noindex }) {
  const url = SITE + path;
  const tags = [
    `<meta name="description" content="${esc(description)}" />`,
    noindex ? `<meta name="robots" content="noindex" />` : `<link rel="canonical" href="${url}" />`,
    `<meta property="og:site_name" content="BANTAY" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:locale" content="en_PH" />`,
    `<meta property="og:title" content="${esc(title)}" />`,
    `<meta property="og:description" content="${esc(description)}" />`,
    noindex ? "" : `<meta property="og:url" content="${url}" />`,
    `<meta property="og:image" content="${SITE}${P.image}" />`,
    `<meta property="og:image:width" content="1200" />`,
    `<meta property="og:image:height" content="630" />`,
    `<meta property="og:image:alt" content="${esc(P.imageAlt)}" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    data ? ld(data) : "",
  ].filter(Boolean).join("\n    ");
  const out = shell
    .replace(/<title>[^<]*<\/title>/, () => `<title>${esc(title)}</title>`)
    .replace(/<meta name="description"[^>]*\/>/, () => tags)
    .replace(`<div id="root"></div>`, () => `<div id="root">${prerender(heading, description, extra)}</div>`);
  if (!out.includes(`<link rel="canonical"`) && !noindex) throw new Error(`route-pages: head not rewritten for ${path}`);
  if (!out.includes(`<div id="root"><main`)) throw new Error(`route-pages: #root not found for ${path}`);
  return out;
}

const sitemap = [];
function write(path, opts, { lastmod } = {}) {
  const file = path === "/" ? join(dist, "index.html") : join(dist, `${path.slice(1)}.html`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, page({ path, ...opts }));
  sitemap.push({ loc: SITE + path, lastmod });
}

// Home, the fallback page and the section pages.
const home = { ...P.home, data: {
  "@context": "https://schema.org", "@type": "WebSite", name: "BANTAY", alternateName: "BANTAY Philippine Hazard Watch",
  url: `${SITE}/`, description: P.home.description, inLanguage: "en-PH",
} };
write("/", home, { lastmod: today });
writeFileSync(join(dist, "404.html"), page({ path: "/", ...P.home, noindex: true }));
write("/earthquakes", P.earthquakes, { lastmod: today });
write("/typhoons", P.typhoons, { lastmod: today });
write("/floods", P.floods, { lastmod: today });
write("/place", P.place);
write("/methodology", P.methodology);
write("/privacy", P.privacy);

// One page per volcano; monitored ones carry the current PHIVOLCS alert level, refreshed on
// every deploy (the data job redeploys the site every few hours).
for (const v of volcanoes) {
  const path = `/volcano/${v.slug}`;
  const where = listJoin(v.province || v.region);
  const type = v.type.replace(/\(es\)$/, "").toLowerCase();
  const last = v.lastEruption?.year != null ? `last eruption ${fmtYear(v.lastEruption.year)}` : "no dated eruption";
  const description = v.monitored && v.alert
    ? `${v.name} Volcano in ${where} is at PHIVOLCS Alert Level ${v.alert.level} as of ${fmtDate(v.alert.date)}. ` +
      "See its 30-day eruption risk index, the latest monitoring signals and its eruption history."
    : `${v.name} Volcano (${type}, ${v.elevation.toLocaleString("en")} m) in ${where}, ${last}. ` +
      "Eruption history, geology and long-term eruption risk.";
  const facts = [
    ["Location", `${where}${v.region && v.region !== v.province ? `, ${v.region}` : ""}, Philippines`],
    ["Type", type], ["Elevation", `${v.elevation.toLocaleString("en")} m`],
    v.alert && ["PHIVOLCS alert level", `${v.alert.level}${v.alert.status ? ` (${v.alert.status})` : ""}, ${fmtDate(v.alert.date)}`],
    v.risk?.band && v.monitored && ["30-day eruption risk index", `${Math.round(v.risk.score)} (${v.risk.band})`],
    ["Last eruption", v.lastEruption?.year != null ? fmtYear(v.lastEruption.year) : "none dated"],
  ].filter(Boolean);
  const extra = `<dl>${facts.map(([k, val]) => `<dt>${esc(k)}</dt><dd>${esc(val)}</dd>`).join("")}</dl>`;
  write(path, {
    title: (v.monitored ? P.volcano.title : P.volcano.titleOther).replace("{name}", v.name),
    heading: `${v.name} Volcano`, description, extra,
    data: {
      "@context": "https://schema.org", "@type": "Volcano", name: `${v.name} Volcano`, url: SITE + path, description,
      geo: { "@type": "GeoCoordinates", latitude: v.lat, longitude: v.lon, elevation: v.elevation },
      containedInPlace: { "@type": "AdministrativeArea", name: where, containedInPlace: { "@type": "Country", name: "Philippines" } },
    },
  }, { lastmod: v.monitored ? today : undefined });
}

writeFileSync(join(dist, "sitemap.xml"),
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
  sitemap.map(({ loc, lastmod }) => `  <url><loc>${loc}</loc>${lastmod ? `<lastmod>${lastmod}</lastmod>` : ""}</url>`).join("\n") +
  "\n</urlset>\n");
writeFileSync(join(dist, "robots.txt"), `User-agent: *\nAllow: /\n\nSitemap: ${SITE}/sitemap.xml\n`);
console.log(`route pages: ${sitemap.length} written (+ 404.html, sitemap.xml, robots.txt)`);
