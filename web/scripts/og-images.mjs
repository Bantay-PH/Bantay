// Share images (1200 x 630) for scripts/route-pages.mjs: one per page and language, drawn as SVG and
// rendered to PNG with resvg. A town's image shows its ratings and where it is; a volcano's its alert
// level; a section's its title. Rendering is deterministic, so an unchanged image is byte-for-byte the
// same and Cloudflare does not upload it again.
//
// Fonts: Geist and Geist Mono (SIL Open Font License, scripts/fonts/OFL.txt).
import { Resvg } from "@resvg/resvg-js";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const FONTS = ["Geist-Regular.ttf", "Geist-Medium.ttf", "GeistMono-Regular.ttf"].map((f) => join(here, "fonts", f));
const OUTLINE = JSON.parse(readFileSync(join(here, "og-outline.json"), "utf8"));
export const W = 1200, H = 630;

const C = { bg: "#07080a", ink1: "#f2f2f0", ink2: "#9c9c9c", ink3: "#6b6f74", ember: ["#8a4424", "#b2501f", "#d9601e", "#f47a2e", "#ffa766"],
  neutral: "#5b636b", land: "#121a20", coast: "#2a3842", accent: "#f47a2e", line: "#121417" };
export const levelColor = (l) => (l == null ? "#3c434a" : l <= 0 ? C.neutral : C.ember[Math.min(4, l)]);

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Split text into lines that fit `maxPx` at `size` (Geist averages about 0.48 em a character). */
function wrap(text, size, maxPx, maxLines = 3) {
  const per = Math.max(4, Math.floor(maxPx / (size * 0.48)));
  const lines = [];
  let cur = "";
  for (const w of String(text).split(/\s+/)) {
    if (!cur) cur = w;
    else if ((cur + " " + w).length <= per) cur += " " + w;
    else { lines.push(cur); cur = w; }
  }
  if (cur) lines.push(cur);
  if (lines.length > maxLines) { lines.length = maxLines; lines[maxLines - 1] = lines[maxLines - 1].replace(/\s*\S*$/, "") + "…"; }
  return lines;
}
/** The largest size from `sizes` at which `text` fits in as few lines as possible, up to `lines`. */
function fit(text, sizes, maxPx, lines) {
  for (let n = 1; n <= lines; n++) for (const s of sizes) { const l = wrap(text, s, maxPx, 99); if (l.length <= n) return { size: s, lines: l }; }
  const s = sizes.at(-1);
  return { size: s, lines: wrap(text, s, maxPx, lines) };
}
const textBlock = (lines, x, y, size, fill, opts = "") =>
  lines.map((l, i) => `<text x="${x}" y="${y + i * size * 1.12}" font-size="${size}" fill="${fill}" ${opts}>${esc(l)}</text>`).join("");

/** The islands on the right, with an optional target marker at lon/lat. */
function islands(marker) {
  const [Wl, S, E, N] = OUTLINE.bounds;
  const boxH = 540, boxW = boxH / OUTLINE.aspect, x0 = W - boxW - 50, y0 = 45;
  const path = OUTLINE.rings.map((r) => "M" + r.map(([u, v]) => `${(x0 + u * boxW).toFixed(1)} ${(y0 + v * boxH).toFixed(1)}`).join("L") + "Z").join("");
  let m = "";
  if (marker) {
    const my = (lat) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
    const u = (marker.lon - Wl) / (E - Wl), v = (my(N) - my(marker.lat)) / (my(N) - my(S));
    const x = x0 + u * boxW, y = y0 + v * boxH, c = marker.color ?? C.accent;
    m = `<g stroke="${c}" fill="none" stroke-width="1.5">
      <line x1="${x - 64}" y1="${y}" x2="${x - 16}" y2="${y}" opacity="0.7"/><line x1="${x + 16}" y1="${y}" x2="${x + 64}" y2="${y}" opacity="0.7"/>
      <line x1="${x}" y1="${y - 64}" x2="${x}" y2="${y - 16}" opacity="0.7"/><line x1="${x}" y1="${y + 16}" x2="${x}" y2="${y + 64}" opacity="0.7"/>
      <circle cx="${x}" cy="${y}" r="26" opacity="0.5"/><circle cx="${x}" cy="${y}" r="12"/></g>
      <circle cx="${x}" cy="${y}" r="5" fill="${c}"/>`;
  }
  return `<path d="${path}" fill="${C.land}" stroke="${C.coast}" stroke-width="1.2" stroke-linejoin="round"/>${m}`;
}

function frame(body, { url, marker }) {
  const grid = [...Array(Math.ceil(W / 60))].map((_, i) => `<line x1="${i * 60}" y1="0" x2="${i * 60}" y2="${H}"/>`).join("") +
    [...Array(Math.ceil(H / 60))].map((_, i) => `<line x1="0" y1="${i * 60}" x2="${W}" y2="${i * 60}"/>`).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="Geist">
  <rect width="${W}" height="${H}" fill="${C.bg}"/>
  <rect x="700" width="${W - 700}" height="${H}" fill="#0b1013"/>
  <g stroke="${C.line}" stroke-width="1">${grid}</g>
  ${islands(marker)}
  <g transform="translate(60,66)">
    <circle cx="11" cy="-6" r="10" fill="none" stroke="${C.accent}" stroke-width="2"/><circle cx="11" cy="-6" r="3" fill="${C.accent}"/>
    <text x="34" y="0" font-size="22" font-weight="500" letter-spacing="5" fill="${C.ink1}">BANTAY</text>
    <text x="162" y="-1" font-family="Geist Mono" font-size="13" letter-spacing="3" fill="${C.ink3}">PHILIPPINE HAZARD WATCH</text>
  </g>
  ${body}
  <text x="60" y="${H - 44}" font-family="Geist Mono" font-size="17" letter-spacing="1" fill="${C.ink3}">${esc(url)}</text>
  <path d="M20 20h28M20 20v28M${W - 20} 20h-28M${W - 20} 20v28M20 ${H - 20}h28M20 ${H - 20}v-28M${W - 20} ${H - 20}h-28M${W - 20} ${H - 20}v-28" stroke="${C.ink3}" stroke-width="1.5" fill="none"/>
</svg>`;
}

function bar(y, label, level, word) {
  const segs = [0, 1, 2, 3, 4].map((i) => `<rect x="${60 + i * 62}" y="${y + 16}" width="56" height="8" rx="4" fill="${level != null && i <= level ? levelColor(level) : "#1b1e22"}"/>`).join("");
  return `<text x="60" y="${y}" font-family="Geist Mono" font-size="15" letter-spacing="2" fill="${C.ink2}">${esc(label.toUpperCase())}</text>
    <text x="390" y="${y + 25}" font-size="24" font-weight="500" fill="${(level ?? 0) >= 3 ? C.ember[4] : C.ink1}">${esc(word)}</text>${segs}`;
}

/** A town: name, province, flood and landslide ratings, two figures, and where it is. */
export function townSvg({ name, province, url, flood, slide, levelWord, labels, stats, lat, lon }) {
  const t = fit(name, [84, 72, 60, 50], 610, 2);
  const yTitle = 150 + t.size;
  let y = yTitle + (t.lines.length - 1) * t.size * 1.12;
  const body = [
    `<text x="60" y="140" font-family="Geist Mono" font-size="16" letter-spacing="3" fill="${C.ink3}">${esc(province.toUpperCase())}</text>`,
    textBlock(t.lines, 56, yTitle, t.size, C.ink1, `font-weight="500" letter-spacing="-1.5"`),
    bar(y + 70, labels.flood, flood, flood == null ? labels.notMapped : levelWord[flood]),
    bar(y + 130, labels.slide, slide, slide == null ? labels.notMapped : levelWord[slide]),
    stats.slice(0, 2).map((s, i) => `<text x="${60 + i * 300}" y="${y + 222}" font-size="34" font-weight="500" fill="${C.ink1}">${esc(s.value)}</text>
      ${textBlock(wrap(s.label, 15, 270, 2), 60 + i * 300, y + 248, 15, C.ink2)}`).join(""),
  ].join("");
  return frame(body, { url, marker: { lat, lon } });
}

/** A volcano: name, where, alert level and risk index, or its last eruption. */
export function volcanoSvg({ name, where, url, alert, alertLabel, statusWord, risk, riskLabel, riskWord, note, lat, lon }) {
  const t = fit(name, [84, 72, 60], 610, 2);
  const yTitle = 150 + t.size;
  const y = yTitle + (t.lines.length - 1) * t.size * 1.12;
  const col = alert != null ? (alert >= 3 ? C.ember[4] : alert >= 1 ? C.ember[3] : C.neutral) : C.neutral;
  const body = [
    `<text x="60" y="140" font-family="Geist Mono" font-size="16" letter-spacing="3" fill="${C.ink3}">${esc(where.toUpperCase())}</text>`,
    textBlock(t.lines, 56, yTitle, t.size, C.ink1, `font-weight="500" letter-spacing="-1.5"`),
    alert != null
      ? `<text x="60" y="${y + 150}" font-size="120" font-weight="500" fill="${col}">${alert}</text>
         <text x="150" y="${y + 92}" font-family="Geist Mono" font-size="15" letter-spacing="2" fill="${C.ink2}">${esc(alertLabel.toUpperCase())}</text>
         ${textBlock(wrap(statusWord, 28, 300, 2), 150, y + 128, 28, C.ink1, `font-weight="500"`)}
         ${risk != null ? `<text x="470" y="${y + 92}" font-family="Geist Mono" font-size="15" letter-spacing="2" fill="${C.ink2}">${esc(riskLabel.toUpperCase())}</text>
           <text x="470" y="${y + 146}" font-size="56" font-weight="500" fill="${risk >= 60 ? C.ember[4] : C.ink1}">${Math.round(risk)}</text>
           <text x="470" y="${y + 176}" font-size="20" fill="${C.ink2}">${esc(riskWord)}</text>` : ""}`
      : textBlock(wrap(note, 30, 600, 3), 60, y + 100, 30, C.ink2),
  ].join("");
  return frame(body, { url, marker: { lat, lon, color: col === C.neutral ? C.accent : col } });
}

/** A section page or the towns index: its title and a line under it. */
export function sectionSvg({ eyebrow, title, line, url }) {
  const t = fit(title, [72, 60, 52, 44], 610, 3);
  const yTitle = 150 + t.size;
  const y = yTitle + (t.lines.length - 1) * t.size * 1.12;
  const body = [
    `<text x="60" y="140" font-family="Geist Mono" font-size="16" letter-spacing="3" fill="${C.accent}">${esc(eyebrow.toUpperCase())}</text>`,
    textBlock(t.lines, 56, yTitle, t.size, C.ink1, `font-weight="500" letter-spacing="-1.2"`),
    textBlock(wrap(line, 24, 600, 4), 60, y + 70, 24, C.ink2),
  ].join("");
  return frame(body, { url, marker: null });
}

// Rendering: resvg draws the SVG, sharp reduces it to a palette PNG (about 30 kB, a third of the
// full-colour file). Images are cached by the SVG's content in web/.og-cache, so a build whose pages did
// not change copies instead of rendering (the deploy workflow keeps that folder between runs).
const CACHE = join(here, "..", ".og-cache");
const queue = [];
/** Queue an image: the SVG, rendered to `file`. */
export function renderPng(svg, file) { queue.push({ svg, file }); }
/** Render or copy every queued image; returns counts. */
export async function flushImages(concurrency = 8) {
  const { default: sharp } = await import("sharp");
  const { createHash } = await import("node:crypto");
  const { copyFileSync, existsSync, readdirSync, unlinkSync } = await import("node:fs");
  mkdirSync(CACHE, { recursive: true });
  const used = new Set();
  let made = 0, copied = 0, next = 0;
  const work = async () => {
    while (next < queue.length) {
      const { svg, file } = queue[next++];
      const key = createHash("sha1").update(svg).digest("hex") + ".png";
      used.add(key);
      const cached = join(CACHE, key);
      mkdirSync(dirname(file), { recursive: true });
      if (existsSync(cached)) { copyFileSync(cached, file); copied++; continue; }
      const png = new Resvg(svg, { fitTo: { mode: "width", value: W }, font: { fontFiles: FONTS, loadSystemFonts: false, defaultFontFamily: "Geist" } }).render().asPng();
      const small = await sharp(png).png({ palette: true, colors: 64, compressionLevel: 9, effort: 7 }).toBuffer();
      writeFileSync(cached, small);
      writeFileSync(file, small);
      made++;
    }
  };
  await Promise.all([...Array(concurrency)].map(work));
  // drop cached images no page uses any more, so the cache does not grow without end
  let pruned = 0;
  for (const f of readdirSync(CACHE)) if (f.endsWith(".png") && !used.has(f)) { unlinkSync(join(CACHE, f)); pruned++; }
  queue.length = 0;
  return { made, copied, pruned };
}
