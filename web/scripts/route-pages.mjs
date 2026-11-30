// After `vite build`: give every route its own index.html so static hosts such as
// GitHub Pages serve deep links (/volcano/mayon, /earthquakes, …) as real pages
// with a 200 status, each with its own title and description for link previews
// and search engines. 404.html stays as the fallback for anything else.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const dist = join(dirname(fileURLToPath(import.meta.url)), "..", "dist");
const shell = readFileSync(join(dist, "index.html"), "utf8");
const BRAND = "BANTAY";
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function page(title, description) {
  const tags = [
    `<meta name="description" content="${esc(description)}" />`,
    `<meta property="og:site_name" content="${BRAND}" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:title" content="${esc(title)}" />`,
    `<meta property="og:description" content="${esc(description)}" />`,
    `<meta name="twitter:card" content="summary" />`,
  ].join("\n    ");
  return shell
    .replace(/<title>[^<]*<\/title>/, `<title>${esc(title)}</title>`)
    .replace(/<meta name="description"[^>]*\/>/, tags);
}

function write(route, title, description) {
  const file = route ? join(dist, route, "index.html") : join(dist, "index.html");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, page(title, description));
}

const home = ["BANTAY · Philippine Hazard Watch",
  "Live 3D risk tracking for the Philippines across volcanoes, earthquakes, typhoons, floods and landslides."];
write("", ...home);
writeFileSync(join(dist, "404.html"), page(...home)); // fallback for any other path

write("earthquakes", `Earthquakes · ${BRAND}`,
  "Active aftershock sequences, estimated shaking and the towns likely affected, and every PHIVOLCS-located earthquake since 2018.");
write("typhoons", `Typhoons · ${BRAND}`,
  "Active tropical cyclones near the Philippines and every storm track since 1980, with replays and exposure by place.");
write("place", `Area lookup · ${BRAND}`,
  "Typhoon, flood, landslide, earthquake and volcano hazards for any Philippine city, town or point on the map.");
write("methodology", `Methodology · ${BRAND}`,
  "How each hazard is measured, where the data comes from, and how well the models hold up when tested on history they had not seen.");

const volcanoes = JSON.parse(readFileSync(join(dist, "data", "volcanoes.json"), "utf8"));
for (const v of volcanoes) {
  const where = [v.province, v.region].filter(Boolean).join(", ");
  const desc = v.monitored
    ? `${v.name}${where ? ` (${where})` : ""}: PHIVOLCS alert level, the 30-day eruption risk index and its track record, latest monitoring signals and eruption history.`
    : `${v.name}${where ? ` (${where})` : ""}: eruption history, geology and long-term eruption risk.`;
  write(`volcano/${v.slug}`, `${v.name} Volcano · ${BRAND}`, desc);
}
console.log(`route pages: ${5 + volcanoes.length} written (+ 404.html)`);
