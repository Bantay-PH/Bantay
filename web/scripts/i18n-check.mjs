// Translation bookkeeping. English text in the code is the source; this finds every phrase
// passed to t(), tx() or tk() (see src/lib/i18n.tsx), plus the page titles and descriptions in
// src/lib/pages.json, and checks each language's dictionary (src/i18n/<lang>.json) against them.
//
//   node scripts/i18n-check.mjs                 report: missing, unused and malformed entries
//   node scripts/i18n-check.mjs --keys out.json write every source phrase with where it is used
//   node scripts/i18n-check.mjs --missing dir   write <dir>/<lang>.json: untranslated phrases, same form
//   node scripts/i18n-check.mjs --prune         drop dictionary entries no longer in the code
//   node scripts/i18n-check.mjs --strict        exit 1 if anything is missing or malformed
import { readFileSync, writeFileSync, readdirSync, statSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const LANGS = ["tl", "ceb"];
const walk = (d) => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : /\.(ts|tsx|mjs)$/.test(p) ? [p] : []; });
const files = [...walk(join(root, "src")), join(root, "scripts", "route-pages.mjs"), join(root, "scripts", "articles.mjs")];

const keys = new Map(); // phrase -> first file that uses it
const problems = [];
for (const f of files) {
  const src = readFileSync(f, "utf8");
  const rel = f.slice(root.length + 1);
  for (const m of src.matchAll(/(?<![\w.$])(t|tx|tk)\(\s*("(?:[^"\\\n]|\\.)*")/g)) {
    const k = JSON.parse(m[2]);
    if (!keys.has(k)) keys.set(k, rel);
  }
  // the first argument must be a plain double-quoted string, or a value marked elsewhere with tk()
  for (const m of src.matchAll(/(?<![\w.$])(t|tx|tk)\(\s*(['`])/g)) {
    const line = src.slice(0, m.index).split("\n").length;
    problems.push(`${rel}:${line}: ${m[1]}() needs a double-quoted string, found ${m[2]}`);
  }
}
const pages = JSON.parse(readFileSync(join(root, "src", "lib", "pages.json"), "utf8"));
(function collect(o) {
  for (const [k, v] of Object.entries(o)) {
    if (v && typeof v === "object") collect(v);
    else if (typeof v === "string" && k !== "site" && k !== "image" && !keys.has(v)) keys.set(v, "src/lib/pages.json");
  }
})(pages);

// Wording that comes from the data files, not the code: small fixed vocabularies and a few
// sentences written by the pipeline. The app passes these through t() where they are shown.
// They are read from the current data, so a new value shows up here as "missing" until translated
// (the site shows it in English meanwhile).
const data = (p) => JSON.parse(readFileSync(join(root, "public", "data", p), "utf8"));
const add = (k, where) => { if (typeof k === "string" && k.trim() && !keys.has(k)) keys.set(k, where); };
const tryData = (label, fn) => { try { fn(); } catch (e) { problems.push(`data vocabulary "${label}" could not be read: ${e.message}`); } };
tryData("model", () => {
  const m = data("model.json");
  Object.keys(m.metrics).forEach((k) => add(k, "data: name of a model test result (Methodology page)"));
  for (const [row, cols] of Object.entries(m.baselines)) {
    add(row, "data: row of the model comparison table");
    Object.keys(cols).forEach((c) => add(c, "data: column of the model comparison table"));
  }
  for (const [group, rows] of Object.entries(m.experiments ?? {})) {
    for (const [name, cols] of Object.entries(rows)) {
      if (group !== "perVolcano") add(name.replace(/-/g, " ").replace(/^./, (x) => x.toUpperCase()), "data: name of a model variant that was compared");
      Object.keys(cols).forEach((c) => add(c, "data: column of the model comparison table"));
    }
  }
  m.events.forEach((e) => add(e.kind, "data: type of eruption"));
  m.features.forEach((f) => {
    add(f.label, "data: name of a monitoring signal used by the volcano risk index");
    if (!String(f.key).startsWith("vol_")) add(f.description, "data: what that monitoring signal measures");
  });
  m.notes.forEach((n) => add(n, "data: a limitation of the volcano risk model (Methodology page)"));
});
tryData("sources", () => data("manifest.json").sources.forEach((x) => add(x.note, "data: what a data source is used for (Methodology page)")));
tryData("earthquakes", () => {
  const q = data("quakes/summary.json"), b = q.aftershock.backtest;
  add(b.target, "data: what the aftershock model was tested on");
  add(b.window, "data: what the aftershock model was tested on");
  Object.keys(b.models).forEach((k) => add(k, "data: an aftershock forecasting approach that was compared"));
  Object.keys(q.cityHazardTest).forEach((k) => add(k, "data: a variant of the city earthquake test"));
  q.cities.forEach((c) => c.faultSlip && add(String(c.faultSlip).toLowerCase().replace(/_/g, " "), "data: how a fault moves (geology term)"));
});
tryData("volcanoes", () => {
  for (const v of data("volcanoes.json")) {
    add(v.type, "data: kind of volcano");
    add(String(v.type).replace(/\(es\)$/, ""), "data: kind of volcano");
    (v.risk?.drivers ?? []).forEach((d) => add(d.label, "data: name of a monitoring signal used by the volcano risk index"));
  }
  for (const f of readdirSync(join(root, "public", "data", "volcano"))) {
    const d = data(`volcano/${f}`);
    for (const e of [...(d.eruptions ?? []), ...(d.events ?? [])]) {
      const k = e.kind;
      if (!k) continue;
      // long catalog titles carry lists of dates in brackets; lists show only the part before them
      if (k.length > 48 && k.includes("(")) add(k.slice(0, k.indexOf("(")).trim(), "data: type of eruption");
      if (!/\d{4}/.test(k)) add(k, "data: type of eruption");
    }
  }
});
tryData("landslides", () => data("hazard/landslides.json").forEach((x) => x.trigger && add(String(x.trigger).replace(/_/g, " "), "data: what triggered a landslide")));
for (const k of ["Tropical cyclone", "Heavy rain", "Monsoonal rain", "Torrential rain", "Tropical storm", "Typhoon", "Brief torrential rain", "Flood"]) add(k, "data: cause of a recorded flood");
for (const k of ["Green", "Orange", "Red"]) add(k, "data: GDACS alert colour");

const marks = (s) => [...s.matchAll(/\{\w+\}|<\/?\w+>/g)].map((m) => m[0]).sort().join(" ");
const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; };
const has = (name) => process.argv.includes(name);

if (arg("--keys")) writeFileSync(arg("--keys"), JSON.stringify([...keys].map(([en, where]) => ({ en, where })), null, 1));
console.log(`${keys.size} phrases in ${files.length} files`);

let bad = problems.length;
for (const lang of LANGS) {
  const path = join(root, "src", "i18n", `${lang}.json`);
  const dict = JSON.parse(readFileSync(path, "utf8"));
  const missing = [...keys.keys()].filter((k) => !(k in dict) || !String(dict[k]).trim()).sort();
  const unused = Object.keys(dict).filter((k) => !keys.has(k));
  const broken = Object.entries(dict).filter(([k, v]) => keys.has(k) && marks(k) !== marks(String(v)));
  const dashes = Object.entries(dict).filter(([, v]) => String(v).includes("—"));
  console.log(`${lang}: ${Object.keys(dict).length - unused.length} translated, ${missing.length} missing, ${unused.length} unused, ` +
    `${broken.length} with different placeholders or tags, ${dashes.length} with an em dash`);
  for (const [k, v] of broken.slice(0, 20)) console.log(`  placeholders differ: ${JSON.stringify(k)} -> ${JSON.stringify(v)}`);
  for (const [k] of dashes.slice(0, 10)) console.log(`  em dash: ${JSON.stringify(k)}`);
  bad += missing.length + broken.length + dashes.length;
  if (arg("--missing")) {
    mkdirSync(arg("--missing"), { recursive: true });
    writeFileSync(join(arg("--missing"), `${lang}.json`), JSON.stringify(missing.map((en) => ({ en, where: keys.get(en) })), null, 1));
  }
  if (has("--prune") && unused.length) {
    for (const k of unused) delete dict[k];
    writeFileSync(path, JSON.stringify(dict, null, 1) + "\n");
    console.log(`  pruned ${unused.length} unused entries`);
  }
}
for (const p of problems) console.log(p);
if (has("--strict") && bad) process.exit(1);
