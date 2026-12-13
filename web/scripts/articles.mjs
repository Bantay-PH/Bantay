// Reading pages for scripts/route-pages.mjs: one per province, named active fault, named storm that
// came near the country and strong earthquake, their index pages, and the extra text on each town's
// page. Each is written once, here, as plain HTML. The page file carries it for crawlers that do not
// run JavaScript, and the app shows the same HTML (src/components/Article.tsx), so a visitor and a
// search engine read the same words and follow the same links.
//
// prepareArticles() does the measuring once (which towns a storm passed, how hard an earthquake shook
// each town, which towns sit by a fault). writeArticles() writes the pages for one language.
// Text goes through t() exactly as in route-pages.mjs; scripts/i18n-check.mjs reads this file too.
//
// Addresses must never change once published: a province's and a fault's come from its name, a
// storm's from its name and season, an earthquake's from data/quakes/events.json (pipeline/quake_pages.py).
import { writeFileSync } from "node:fs";
import { join } from "node:path";

export const slugify = (s) => String(s).normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase()
  .replace(/\(.*?\)/g, " ").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

const KT = 1.852;
const DIRS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
/** compass direction from a to b */
const dirFrom = (aLat, aLon, bLat, bLon) => {
  const r = Math.PI / 180, y = Math.sin((bLon - aLon) * r) * Math.cos(bLat * r);
  const x = Math.cos(aLat * r) * Math.sin(bLat * r) - Math.sin(aLat * r) * Math.cos(bLat * r) * Math.cos((bLon - aLon) * r);
  return DIRS[Math.round((((Math.atan2(y, x) / r) + 360) % 360) / 45) % 8];
};
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2 : 0; };
const topBy = (xs, n, cmp) => [...xs].sort(cmp).slice(0, n);
/** GEM's fault names as people write them: a fault that is only a place name gets the word, typos are fixed */
const faultName = (n) => {
  const s = n.replace(/Sytem/g, "System").replace(/Southermost/g, "Southernmost").replace(/\bFS\b/g, "Fault System").replace(/\bfault\b/g, "Fault")
    .replace(/(North|South)(\d)$/, "$1 $2").replace(/NorthWest/g, "Northwest").replace(/SouthWest/g, "Southwest");
  return /fault|lineament/i.test(s) ? s : `${s} Fault`;
};

// ------------------------------------------------------------------ measuring, once for all languages
export function prepareArticles({ readData, towns, townFacts, faults, storms, quakeHistory, volcanoes, outline, kmBetween, segKm, mmi, provinceName, plainName }) {
  const T = towns;
  const provOf = (m) => provinceName(m.province);

  // ---- provinces
  const provBy = new Map();
  for (const m of T) {
    const p = provOf(m);
    if (!p) continue;
    if (!provBy.has(p)) provBy.set(p, []);
    provBy.get(p).push(m);
  }
  const provinces = [...provBy].map(([name, list]) => ({ name, slug: slugify(name), towns: list })).sort((a, b) => a.name.localeCompare(b.name));
  const provSlug = new Map(provinces.map((p) => [p.name, p.slug]));
  if (new Set(provSlug.values()).size !== provinces.length) throw new Error("articles: two provinces share an address");

  // ---- faults
  const byFault = new Map();
  for (const f of faults) {
    const n = f.properties.name;
    if (!n) continue;
    if (!byFault.has(n)) byFault.set(n, { raw: n, segs: [], slip: f.properties.slip_type ?? null });
    byFault.get(n).segs.push(f.geometry.coordinates);
  }
  const traceKm = (F, lat, lon) => {
    let best = Infinity;
    for (const c of F.segs) for (let i = 0; i < c.length - 1; i++) best = Math.min(best, segKm(lat, lon, c[i], c[i + 1]));
    return best;
  };
  const faultPages = [];
  for (const F of byFault.values()) {
    const pts = F.segs.flat();
    F.box = [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1])), Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))];
    F.lengthKm = F.segs.reduce((s, c) => s + c.slice(1).reduce((q, p, i) => q + kmBetween(c[i][1], c[i][0], p[1], p[0]), 0), 0);
    const inBox = (lat, lon, pad) => lon >= F.box[0] - pad && lon <= F.box[2] + pad && lat >= F.box[1] - pad && lat <= F.box[3] + pad;
    F.near = T.filter((m) => inBox(m.lat, m.lon, 0.7)).map((m) => ({ m, km: traceKm(F, m.lat, m.lon) })).filter((x) => x.km <= 50).sort((a, b) => a.km - b.km);
    if (!F.near.length) continue; // far offshore, or outside the country: nothing to say about towns
    F.name = faultName(F.raw);
    F.slug = slugify(F.name);
    F.close = F.near.filter((x) => x.km <= 15);
    const count = new Map();
    for (const x of F.close.length ? F.close : F.near.slice(0, 3)) { const p = provOf(x.m); if (p) count.set(p, (count.get(p) ?? 0) + 1); }
    F.provinces = [...count].sort((a, b) => b[1] - a[1]).map(([p]) => p);
    F.quakes = [];
    for (let i = 0; i < quakeHistory.mag.length; i++) {
      if (quakeHistory.mag[i] < 6 || !inBox(quakeHistory.lat[i], quakeHistory.lon[i], 0.4)) continue;
      const km = traceKm(F, quakeHistory.lat[i], quakeHistory.lon[i]);
      if (km <= 25) F.quakes.push({ i, km, mag: quakeHistory.mag[i], date: quakeHistory.time[i], lat: quakeHistory.lat[i], lon: quakeHistory.lon[i] });
    }
    F.quakes.sort((a, b) => b.mag - a.mag || (a.date < b.date ? 1 : -1));
    faultPages.push(F);
  }
  faultPages.sort((a, b) => a.name.localeCompare(b.name));
  if (new Set(faultPages.map((f) => f.slug)).size !== faultPages.length) throw new Error("articles: two faults share an address");
  const faultByRaw = new Map(faultPages.map((f) => [f.raw, f]));

  // ---- storms: every town each storm's centre came near, with the wind at that moment
  const EPOCH = Date.UTC(1980, 0, 1);
  const stormNear = (st) => {
    const n = st.lat.length, out = [];
    if (n < 2) return out;
    let la0 = Infinity, la1 = -Infinity, lo0 = Infinity, lo1 = -Infinity;
    for (let i = 0; i < n; i++) { la0 = Math.min(la0, st.lat[i]); la1 = Math.max(la1, st.lat[i]); lo0 = Math.min(lo0, st.lon[i]); lo1 = Math.max(lo1, st.lon[i]); }
    for (let ti = 0; ti < T.length; ti++) {
      const m = T[ti];
      if (m.lat < la0 - 3 || m.lat > la1 + 3 || m.lon < lo0 - 3 || m.lon > lo1 + 3) continue;
      const k = Math.cos((m.lat * Math.PI) / 180) * 111.32;
      let best = Infinity, wind = 0, hour = 0;
      for (let i = 0; i < n - 1; i++) {
        const ax = (st.lon[i] - m.lon) * k, ay = (st.lat[i] - m.lat) * 110.57, bx = (st.lon[i + 1] - m.lon) * k, by = (st.lat[i + 1] - m.lat) * 110.57;
        const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy, f = L > 0 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L)) : 0;
        const km = Math.hypot(ax + f * dx, ay + f * dy);
        if (km < best) {
          const w0 = st.w[i] ?? st.w[i + 1] ?? 0, w1 = st.w[i + 1] ?? w0;
          best = km; wind = w0 + f * (w1 - w0); hour = st.t[i] + f * (st.t[i + 1] - st.t[i]);
        }
      }
      if (best <= 300) out.push({ ti, km: best, wind, hour });
    }
    return out.sort((a, b) => a.km - b.km);
  };
  const seen = new Set(), stormPages = [];
  for (const st of [...storms].sort((a, b) => (a.start < b.start ? -1 : 1))) {
    if (!st.name || st.name === "Unnamed") continue;
    const key = `${st.name}|${st.season}|${st.start}`;
    if (seen.has(key)) continue; // the archive sometimes lists a provisional track twice
    seen.add(key);
    const near = stormNear(st);
    if (!near.some((x) => x.km <= 200 && x.wind >= 34)) continue;
    stormPages.push({ st, near, within: near.filter((x) => x.km <= 100) });
  }
  const stormSlugs = new Set();
  for (const S of stormPages) {
    const base = `${slugify(S.st.name)}-${S.st.season}`;
    let slug = base, n = 1;
    while (stormSlugs.has(slug)) slug = `${base}-${++n}`;
    stormSlugs.add(slug);
    S.slug = slug;
    S.label = S.st.local ? `${S.st.name} (${S.st.local})` : S.st.name;
    S.nTy = S.within.filter((x) => x.wind >= 64).length;
    S.nTs = S.within.filter((x) => x.wind >= 34).length;
    S.closestDate = new Date(EPOCH + S.near[0].hour * 3600e3).toISOString().slice(0, 10);
    const count = new Map();
    for (const x of S.within) { const p = provOf(T[x.ti]); if (p) count.set(p, (count.get(p) ?? 0) + 1); }
    S.provinces = [...count].sort((a, b) => b[1] - a[1]).map(([p]) => p);
  }
  const stormById = new Map(stormPages.map((S) => [S.st.id, S]));
  const townStorms = T.map(() => []);
  for (const S of stormPages) for (const x of S.within) if (x.wind >= 64) townStorms[x.ti].push({ S, km: x.km, wind: x.wind });
  const seasons = new Map();
  for (const S of stormPages) { if (!seasons.has(S.st.season)) seasons.set(S.st.season, []); seasons.get(S.st.season).push(S); }

  // ---- earthquakes with their own page
  let events = [];
  try { events = readData("quakes/events.json").events; } catch { /* no register yet: no earthquake pages */ }
  const catalog = readData("quakes/catalog.json"), catEpoch = Date.parse(catalog.epoch), catLast = catalog.t.at(-1);
  const lowerBound = (arr, x) => { let lo = 0, hi = arr.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (arr[mid] < x) lo = mid + 1; else hi = mid; } return lo; };
  const nearestTown = (lat, lon) => {
    let best = null, bd = Infinity;
    for (const m of T) { const d = kmBetween(lat, lon, m.lat, m.lon); if (d < bd) { bd = d; best = m; } }
    return { m: best, km: bd, dir: dirFrom(best.lat, best.lon, lat, lon) };
  };
  const quakePages = events.map((e) => {
    const depth = e.depth || 10, felt = [];
    let nearest = null, bd = Infinity;
    for (let ti = 0; ti < T.length; ti++) {
      const m = T[ti], km = kmBetween(e.lat, e.lon, m.lat, m.lon);
      if (km < bd) { bd = km; nearest = m; }
      if (km > 600) continue;
      const I = mmi(e.mag, km, depth);
      if (I >= 2.5) felt.push({ ti, km, I });
    }
    felt.sort((a, b) => b.I - a.I || a.km - b.km);
    const Q = { e, felt, near: { m: nearest, km: bd, dir: dirFrom(nearest.lat, nearest.lon, e.lat, e.lon) }, date: e.pht.slice(0, 10), clock: e.pht.slice(11, 16) };
    Q.nFelt = felt.length;
    Q.nStrong = felt.filter((x) => x.I >= 4.5).length;
    Q.province = provOf(nearest);
    Q.offshore = bd > 40;
    if (e.source === "PHIVOLCS") {
      const t0 = (Date.parse(e.time) - catEpoch) / 86400e3, R = Math.max(30, Math.min(150, 10 ** (-3.22 + 0.69 * e.mag)));
      let n = 0, largest = null, self = false;
      for (let i = lowerBound(catalog.t, t0 - 0.006); i < catalog.t.length && catalog.t[i] <= t0 + 7; i++) {
        const km = kmBetween(e.lat, e.lon, catalog.lat[i], catalog.lon[i]);
        if (!self && Math.abs(catalog.t[i] - t0) <= 0.011 && Math.abs(catalog.mag[i] - e.mag) < 0.05 && km < 5) { self = true; continue; } // the earthquake itself
        if (km > R) continue;
        n++;
        if (largest == null || catalog.mag[i] > largest) largest = catalog.mag[i];
      }
      Q.after = { n, largest, km: Math.round(R), complete: catLast - t0 >= 7 };
    }
    let fb = null;
    for (const F of faultPages) {
      if (e.lon < F.box[0] - 0.4 || e.lon > F.box[2] + 0.4 || e.lat < F.box[1] - 0.4 || e.lat > F.box[3] + 0.4) continue;
      const km = traceKm(F, e.lat, e.lon);
      if (km <= 30 && (!fb || km < fb.km)) fb = { F, km };
    }
    Q.fault = fb;
    return Q;
  });
  for (const Q of quakePages) {
    Q.others = topBy(quakePages.filter((o) => o !== Q && Math.abs(o.e.lat - Q.e.lat) < 1.2 && kmBetween(Q.e.lat, Q.e.lon, o.e.lat, o.e.lon) <= 100), 6,
      (a, b) => b.e.mag - a.e.mag || (a.e.time < b.e.time ? 1 : -1));
  }
  // an earthquake from the long USGS list (dates only) that has a page: same days, close by, about the same size
  const byDay = new Map();
  for (const Q of quakePages) for (const d of [Q.date, Q.e.time.slice(0, 10)]) { if (!byDay.has(d)) byDay.set(d, new Set()); byDay.get(d).add(Q); }
  const pageFor = (date, lat, lon, mag) => {
    let best = null, bd = Infinity;
    for (const Q of byDay.get(date) ?? []) {
      const km = kmBetween(lat, lon, Q.e.lat, Q.e.lon);
      if (km <= 150 && Math.abs(Q.e.mag - mag) <= 0.7 && km < bd) { bd = km; best = Q; }
    }
    return best;
  };
  for (const F of faultPages) for (const q of F.quakes) q.Q = pageFor(q.date, q.lat, q.lon, q.mag);

  // ---- the latest earthquakes (the summary's list: magnitude 4 or more in the last 7 days, exact times)
  const quakeSummary = readData("quakes/summary.json");
  const byTime = new Map(quakePages.map((Q) => [Date.parse(Q.e.time), Q]));
  const recent = quakeSummary.recent.map((r) => ({ r, near: nearestTown(r.lat, r.lon), Q: byTime.get(Date.parse(r.time)) ?? null }));
  const nowDays = (Date.parse(quakeSummary.generatedAt) - catEpoch) / 86400e3;
  const countSince = (days, minMag) => { let n = 0; for (let i = lowerBound(catalog.t, nowDays - days); i < catalog.t.length; i++) if (catalog.mag[i] >= minMag) n++; return n; };
  const latest = { recent, generatedAt: quakeSummary.generatedAt, day: countSince(1, 2.5), week: countSince(7, 2.5) };

  // ---- each town: the earthquakes that shook it hardest, and the large floods that reached it
  const floods = readData("hazard/flood_events.json").events.map((f) => ({ ...f, boxes: f.rings.map((r) => [Math.min(...r.map((p) => p[0])), Math.min(...r.map((p) => p[1])), Math.max(...r.map((p) => p[0])), Math.max(...r.map((p) => p[1]))]) }));
  const inRing = (r, lon, lat) => {
    let inside = false;
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      if ((r[i][1] > lat) !== (r[j][1] > lat) && lon < ((r[j][0] - r[i][0]) * (lat - r[i][1])) / (r[j][1] - r[i][1]) + r[i][0]) inside = !inside;
    }
    return inside;
  };
  const H = quakeHistory;
  const town = new Map(T.map((m, ti) => {
    const shook = [];
    let strong = 0;
    for (let i = 0; i < H.mag.length; i++) {
      const km = kmBetween(m.lat, m.lon, H.lat[i], H.lon[i]);
      if (km > 600) continue;
      const I = mmi(H.mag[i], km, H.depth[i] || 10);
      if (I >= 5.5) strong++;
      if (I >= 4.5) shook.push({ i, km, I });
    }
    const quakes = topBy(shook, 5, (a, b) => b.I - a.I).map((x) => ({ ...x, mag: H.mag[x.i], date: H.time[x.i], Q: pageFor(H.time[x.i], H.lat[x.i], H.lon[x.i], H.mag[x.i]) }));
    const hit = floods.filter((f) => f.rings.some((r, k) => m.lon >= f.boxes[k][0] && m.lon <= f.boxes[k][2] && m.lat >= f.boxes[k][1] && m.lat <= f.boxes[k][3] && inRing(r, m.lon, m.lat)));
    return [m.id, { strong, quakes, storms: topBy(townStorms[ti], 5, (a, b) => b.wind - a.wind), floods: hit.sort((a, b) => (a.began < b.began ? 1 : -1)) }];
  }));

  // ---- what each province page adds up
  const townIndex = new Map(T.map((m, i) => [m.id, i]));
  for (const P of provinces) {
    const ids = new Set(P.towns.map((m) => townIndex.get(m.id)));
    P.box = [Math.min(...P.towns.map((m) => m.lon)), Math.min(...P.towns.map((m) => m.lat)), Math.max(...P.towns.map((m) => m.lon)), Math.max(...P.towns.map((m) => m.lat))];
    P.faults = faultPages.filter((F) => F.near.some((x) => x.km <= 10 && ids.has(townIndex.get(x.m.id))));
    P.quakes = topBy(quakePages.filter((Q) => Q.province === P.name && Q.near.km <= 100), 6, (a, b) => b.e.mag - a.e.mag || (a.e.time < b.e.time ? 1 : -1));
    P.storms = topBy(stormPages.map((S) => ({ S, wind: Math.max(0, ...S.within.filter((x) => ids.has(x.ti)).map((x) => x.wind)) })).filter((x) => x.wind >= 64), 6, (a, b) => b.wind - a.wind);
    P.volcanoes = volcanoes.filter((v) => { const n = nearestTown(v.lat, v.lon); return n.km <= 40 && provOf(n.m) === P.name; });
    P.flood = P.towns.filter((m) => (townFacts.get(m.id).flood ?? 0) >= 3).length;
    P.slide = P.towns.filter((m) => (townFacts.get(m.id).slide ?? 0) >= 3).length;
    P.typhoons = median(P.towns.map((m) => townFacts.get(m.id).ty));
    P.hospitals = P.towns.reduce((s, m) => s + townFacts.get(m.id).hospitals, 0);
    P.wet = P.towns.reduce((s, m) => s + townFacts.get(m.id).wet, 0);
  }

  // ---- drawing: the same islands as the share images, in a shared file each page's map zooms into
  const [OW, OS, OE, ON] = outline.bounds, UX = 1000, UY = 1000 * outline.aspect;
  const my = (lat) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
  const proj = {
    x: (lon) => ((lon - OW) / (OE - OW)) * UX, y: (lat) => ((my(ON) - my(lat)) / (my(ON) - my(OS))) * UY,
    perKm: (lat) => UX / ((OE - OW) * 111.32 * Math.cos((lat * Math.PI) / 180)), perDeg: UX / (OE - OW), UX, UY,
  };
  const outlineSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${UX} ${UY.toFixed(1)}"><path d="${
    outline.rings.map((r) => "M" + r.map(([u, v]) => `${(u * UX).toFixed(1)} ${(v * UY).toFixed(1)}`).join("L") + "Z").join("")
  }" fill="#18242d" stroke="#3d525f" stroke-width="0.7" stroke-linejoin="round"/></svg>\n`;

  return { T, provOf, provinces, provSlug, faultPages, faultByRaw, stormPages, stormById, seasons, quakePages, latest, town, proj, outlineSvg, plainName, kmBetween };
}

export function writeOutline(A, dist) { writeFileSync(join(dist, "ph-outline.svg"), A.outlineSvg); }

// ------------------------------------------------------------------ writing, one language
export function writeArticles(A, env) {
  const { L, t, esc, href, asset, write, P, SITE, sitePath, LEVEL, kmText, pct, fmtDate, today, shareUrl, sectionSvg, firstSentence, listJoin } = env;
  const { T, provOf, provinces, provSlug, faultPages, faultByRaw, stormPages, seasons, quakePages, latest, town, proj, plainName } = A;

  // ---- small pieces of HTML
  const a = (path, text) => `<a href="${href(L, path)}">${esc(text)}</a>`;
  const townLink = (m) => a(`/town/${m.slug}`, plainName(m.name));
  const provLink = (p) => (provSlug.has(p) ? a(`/province/${provSlug.get(p)}`, p) : esc(p));
  /** a translated sentence with one <a>…</a> in it, pointing at `url` (an outside site unless it starts with "/") */
  const withLink = (s, url) => esc(s).replace("&lt;a&gt;", url.startsWith("/") ? `<a href="${href(L, url)}">` : `<a href="${esc(url)}" target="_blank" rel="noopener">`).replace("&lt;/a&gt;", "</a>");
  const facts = (rows) => `<dl class="art-facts">${rows.filter(Boolean).map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${v}</dd></div>`).join("")}</dl>`;
  /** columns listed in `opt` are left out on phones, where a wide table would be squeezed unreadable */
  const table = (head, rows, opt = []) => { const cls = (i) => (opt.includes(i) ? ` class="opt"` : "");
    return `<div class="art-scroll"><table class="art-table"><thead><tr>${head.map((x, i) => `<th${cls(i)}>${esc(x)}</th>`).join("")}</tr></thead><tbody>${
      rows.map((r) => `<tr>${r.map((c, i) => `<td${cls(i)}>${c}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`; };
  const list = (items, cls = "art-list") => `<ul class="${cls}">${items.map((x) => `<li>${x}</li>`).join("")}</ul>`;
  const section = (title, body) => (body ? `<section><h2>${esc(title)}</h2>${body}</section>` : "");
  const note = (s) => `<p class="art-note">${s}</p>`;
  const cta = (links) => `<p class="art-cta">${links.map(([path, text], i) => `<a class="btn${i ? "" : " cta"}" href="${href(L, path)}">${esc(text)}</a>`).join("")}</p>`;
  const head = (eyebrow, h1, lede) => `<header data-head><div class="eyebrow">${esc(eyebrow)}</div><h1>${esc(h1)}</h1><p class="lede">${esc(lede)}</p></header>`;
  const crumbs = (items) => ({ "@context": "https://schema.org", "@type": "BreadcrumbList",
    itemListElement: items.map(([name, path], i) => ({ "@type": "ListItem", position: i + 1, name, item: SITE + sitePath(L, path) })) });
  const num = (n) => Number(n).toLocaleString("en");
  const km = (x) => t("{km} km", { km: kmText(x) });
  const kmh = (kt) => t("{speed} km/h", { speed: Math.round(kt * KT) });
  const monthYear = (iso) => fmtDate(iso).replace(/^\d+ /, "");
  const clock12 = (hm) => { const [h, m] = hm.split(":").map(Number); return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`; };
  const ROMAN = ["", "I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X"];
  const MMI = [null, t("Not felt"), t("Weak @shaking"), t("Weak @shaking"), t("Light @shaking"), t("Moderate @shaking"), t("Strong @shaking"), t("Very strong"), t("Severe @shaking"), t("Violent"), t("Extreme")];
  const intensity = (I) => { const r = Math.max(1, Math.min(10, Math.round(I))); return `${ROMAN[r]} · ${esc(MMI[r])}`; };
  const CAT = { TD: t("Tropical depression"), TS: t("Tropical storm"), TY: t("Typhoon"), STY: t("Super typhoon") };
  const catOf = (st) => CAT[st.cat] ?? t("Tropical cyclone");
  const rating = (l) => (l == null ? esc(t("not mapped")) : `<span class="lv lv${l}">${esc(LEVEL[l])}</span>`);

  /** A square map: the islands, a light grid, and whatever `layers` draws. `box` is [west, south, east, north]. */
  const map = (box, layers, caption) => {
    let x0 = proj.x(box[0]), x1 = proj.x(box[2]), y0 = proj.y(box[3]), y1 = proj.y(box[1]);
    const side = Math.max(x1 - x0, y1 - y0) * 1.16, cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    x0 = cx - side / 2; y0 = cy - side / 2;
    const deg = side / proj.perDeg, step = deg > 16 ? 5 : deg > 6 ? 2 : deg > 2.5 ? 1 : deg > 1.1 ? 0.5 : 0.25;
    const west = box[0] - (side / proj.perDeg), east = box[2] + (side / proj.perDeg);
    let grat = "";
    for (let lon = Math.ceil(west / step) * step; lon <= east; lon += step) { const x = proj.x(lon); if (x > x0 && x < x0 + side) grat += `M${x.toFixed(1)} ${y0.toFixed(1)}v${side.toFixed(1)}`; }
    for (let lat = Math.ceil((box[1] - deg) / step) * step; lat <= box[3] + deg; lat += step) { const y = proj.y(lat); if (y > y0 && y < y0 + side) grat += `M${x0.toFixed(1)} ${y.toFixed(1)}h${side.toFixed(1)}`; }
    return `<figure class="art-map"><svg viewBox="${x0.toFixed(1)} ${y0.toFixed(1)} ${side.toFixed(1)} ${side.toFixed(1)}" role="img" aria-label="${esc(caption)}">` +
      `<image href="${asset("/ph-outline.svg")}" x="0" y="0" width="${proj.UX}" height="${proj.UY.toFixed(1)}"/><path class="grat" d="${grat}"/>${layers(side / 100)}</svg>` +
      `<figcaption>${esc(caption)}</figcaption></figure>`;
  };
  /** towns as dots: one path of very short round-capped strokes, a fraction of the size of a circle each */
  const dots = (ms, cls = "pts") => (ms.length ? `<path class="${cls}" d="${ms.map((m) => `M${proj.x(m.lon).toFixed(1)} ${proj.y(m.lat).toFixed(1)}h.01`).join("")}"/>` : "");
  const line = (coords, cls) => `<path class="${cls}" d="M${coords.map(([lon, lat]) => `${proj.x(lon).toFixed(1)} ${proj.y(lat).toFixed(1)}`).join("L")}"/>`;
  const inView = (box, pad) => T.filter((m) => m.lon > box[0] - pad && m.lon < box[2] + pad && m.lat > box[1] - pad && m.lat < box[3] + pad);

  const image = (section) => ({ path: `/og${L.prefix}/${section}.png`, alt: t(P[section].heading) });
  const quakeWhere = (Q) => (Q.offshore ? t("off {province}", { province: Q.province || t("Philippines") })
    : t("near {town}, {province}", { town: plainName(Q.near.m.name), province: Q.province }));
  const quakeLine = (Q) => `${a(`/earthquake/${Q.e.slug}`, t("Magnitude {mag}", { mag: Q.e.mag.toFixed(1) }))} <span>${esc(fmtDate(Q.date))} · ${esc(quakeWhere(Q))}</span>`;
  const stormLine = (S) => `${a(`/typhoon/${S.slug}`, S.label)} <span>${esc(catOf(S.st))} · ${esc(monthYear(S.st.start.slice(0, 10)))}${S.st.maxWind ? ` · ${esc(kmh(S.st.maxWind))}` : ""}</span>`;
  const more = (links) => `<nav class="art-more">${links.map(([path, text]) => a(path, text)).join("")}</nav>`;

  // ---------------------------------------------------------------- provinces
  for (const R of provinces) {
    const path = `/province/${R.slug}`, n = R.towns.length;
    const rows = R.towns.map((m) => ({ m, f: A.townFacts.get(m.id) })).sort((x, y) => (y.m.flood100?.[1] ?? -1) - (x.m.flood100?.[1] ?? -1) || x.m.name.localeCompare(y.m.name));
    const worst = rows.filter((x) => (x.f.flood ?? 0) >= 3).slice(0, 3).map((x) => plainName(x.m.name));
    const s1 = t("{province} has {n} cities and municipalities. {flood} are rated High or Very high for flooding and {slide} for landslides.", { province: R.name, n, flood: R.flood, slide: R.slide });
    const s2 = worst.length ? t("The most flood-prone: {towns}.", { towns: worst.join(", ") }) : "";
    const s3 = t("About {n} typhoons a decade pass within 100 km of a typical town here.", { n: R.typhoons.toFixed(1) });
    const description = [s1, s2].filter(Boolean).join(" ");
    const heading = t("{province}: hazards by town", { province: R.name });
    const article = head(t("Province"), heading, [s1, s2, s3].filter(Boolean).join(" ")) +
      `<div class="art-top">${map(R.box, () => ["x", 0, 1, 2, 3, 4].map((l) => dots(rows.filter((x) => (x.f.flood ?? "x") === l).map((x) => x.m), `pts big lv${l}`)).join(""), t("Towns of {province}, coloured by flood rating.", { province: R.name }))}${facts([
        [t("Cities and municipalities"), num(n)],
        [t("Flooding rated High or Very high"), num(R.flood)],
        [t("Landslide rated High or Very high"), num(R.slide)],
        [t("Typhoons a decade, typical town"), R.typhoons.toFixed(1)],
        R.hospitals ? [t("Hospitals and infirmaries mapped"), num(R.hospitals)] : null,
        R.wet ? [t("Of those, where a 5-year rain floods"), num(R.wet)] : null,
      ])}</div>` +
      section(t("Every town in {province}", { province: R.name }), table(
        [t("Town"), t("Flooding"), t("Land that floods in a 100-year rain"), t("Landslide"), t("Typhoons a decade"), t("Nearest active fault")],
        rows.map(({ m, f }) => [townLink(m), rating(f.flood), m.flood100 ? pct(m.flood100[1]) : esc(t("not mapped")), rating(f.slide), f.ty.toFixed(1),
          f.fault ? `${faultByRaw.has(f.fault.name) ? a(`/fault/${faultByRaw.get(f.fault.name).slug}`, faultByRaw.get(f.fault.name).name) : esc(t("an unnamed fault"))} · ${esc(km(f.fault.km))}` : ""]), [4, 5]) +
        note(esc(t("Flood and landslide ratings come from the UP NOAH hazard maps and cover each town's whole area. Typhoons are counted from storm tracks since 1980.")))) +
      section(t("Active faults by its towns"), R.faults.length ? list(R.faults.map((F) => `${a(`/fault/${F.slug}`, F.name)} <span>${esc(t("about {km} km long", { km: Math.round(F.lengthKm) }))}</span>`)) : "") +
      section(t("Strong earthquakes here"), R.quakes.length ? list(R.quakes.map(quakeLine)) : "") +
      section(t("Strongest typhoons to pass"), R.storms.length ? list(R.storms.map(({ S }) => stormLine(S))) : "") +
      section(t("Volcanoes"), R.volcanoes.length ? list(R.volcanoes.map((v) => a(`/volcano/${v.slug}`, t("{name} Volcano", { name: v.name })))) : "") +
      cta([[`/place?q=${encodeURIComponent(plainName(rows[0].m.name))}`, t("Look up any place on the 3D map →")], ["/floods", t("Flood maps and rain watch →")]]) +
      more([["/provinces", t("All provinces →")], ["/towns", t("All cities and municipalities →")]]);
    write(path, { title: t(P.province.title, { province: R.name }), heading, description, article,
      data: [{ "@context": "https://schema.org", "@type": "AdministrativeArea", name: R.name, url: SITE + sitePath(L, path), description,
        containedInPlace: { "@type": "Country", name: "Philippines" } }, crumbs([[t("All provinces"), "/provinces"], [R.name, path]])],
      imageAlt: t("{province}: hazards by town", { province: R.name }),
    }, { lastmod: env.townLastmod, svg: sectionSvg({ eyebrow: t("Province"), title: R.name, line: firstSentence(s1), url: shareUrl(path) }) });
  }
  write("/provinces", { title: t(P.provinces.title), heading: t(P.provinces.heading), description: t(P.provinces.description),
    article: head(t("Provinces"), t(P.provinces.heading), t(P.provinces.description)) +
      table([t("Province"), t("Cities and municipalities"), t("Flooding rated High or Very high"), t("Landslide rated High or Very high"), t("Typhoons a decade, typical town")],
        provinces.map((R) => [a(`/province/${R.slug}`, R.name), num(R.towns.length), num(R.flood), num(R.slide), R.typhoons.toFixed(1)]), [4]) +
      more([["/towns", t("All cities and municipalities →")], ["/faults", t("Active faults →")]]),
  }, { lastmod: env.townLastmod, svg: sectionSvg({ eyebrow: t("Provinces"), title: t(P.provinces.heading), line: firstSentence(t(P.provinces.description)), url: shareUrl("/provinces") }) });

  // ---------------------------------------------------------------- faults
  const slipWord = (s) => (!s ? null : /Subduction/i.test(s) ? t("Subduction thrust: one plate slides under another")
    : /^(Sinistral|Dextral)/i.test(s) ? t("Strike-slip: the two sides slide past each other sideways")
    : /^Reverse/i.test(s) ? t("Reverse: one side is pushed up over the other") : /^Normal/i.test(s) ? t("Normal: one side drops down") : null);
  for (const F of faultPages) {
    const path = `/fault/${F.slug}`, n5 = F.near.filter((x) => x.km <= 5).length, n10 = F.near.filter((x) => x.km <= 10).length;
    const len = Math.round(F.lengthKm), where = F.provinces.slice(0, 4).join(" / ");
    const s1 = F.close.length ? t("The {fault} is a mapped active fault about {km} km long in {where}.", { fault: F.name, km: len, where: listJoin(where, t("and")) })
      : t("The {fault} is a mapped active fault about {km} km long. The nearest town, {town}, is {far} km from it.", { fault: F.name, km: len, town: plainName(F.near[0].m.name), far: kmText(F.near[0].km) });
    const s2 = n10 ? t("{n} cities and municipalities have their centre within 10 km of its trace.", { n: n10 }) : "";
    const top = F.quakes[0];
    const s3 = top ? t("The largest earthquake recorded within 25 km of it since 1901 was magnitude {mag}, in {year}.", { mag: top.mag.toFixed(1), year: top.date.slice(0, 4) }) : "";
    const description = [s1, s2].filter(Boolean).join(" ");
    const shown = (F.close.length ? F.close : F.near.slice(0, 5)).slice(0, 30);
    const article = head(t("Active fault"), F.name, [s1, s2, s3].filter(Boolean).join(" ")) +
      `<div class="art-top">${map([F.box[0] - 0.15, F.box[1] - 0.15, F.box[2] + 0.15, F.box[3] + 0.15],
        () => dots(inView(F.box, 1.5)) + F.segs.map((c) => line(c, "trace")).join(""), t("The {fault} (line) and the towns around it (dots).", { fault: F.name }))}${facts([
        [t("Length"), esc(t("about {km} km", { km: len }))],
        slipWord(F.slip) ? [t("How it moves"), esc(slipWord(F.slip))] : null,
        [t("Town centres within 5 km"), num(n5)],
        [t("Town centres within 10 km"), num(n10)],
        top ? [t("Largest earthquake within 25 km"), top.Q ? a(`/earthquake/${top.Q.e.slug}`, `M${top.mag.toFixed(1)}, ${top.date.slice(0, 4)}`) : esc(`M${top.mag.toFixed(1)}, ${top.date.slice(0, 4)}`)] : null,
      ])}</div>` +
      section(t("Towns nearest the fault"), table([t("Town"), t("Province"), t("Distance to the fault")],
        shown.map((x) => [townLink(x.m), provLink(provOf(x.m)), esc(km(x.km))])) +
        note(esc(t("Distances run from each town's centre to the mapped trace. Parts of a town can be much closer.")))) +
      section(t("Earthquakes near it since 1901"), F.quakes.length ? list(F.quakes.slice(0, 8).map((q) =>
        `${q.Q ? a(`/earthquake/${q.Q.e.slug}`, t("Magnitude {mag}", { mag: q.mag.toFixed(1) })) : esc(t("Magnitude {mag}", { mag: q.mag.toFixed(1) }))} <span>${esc(fmtDate(q.date))} · ${esc(t("{km} km from the fault", { km: kmText(q.km) }))}</span>`)) +
        note(esc(t("An earthquake near a fault did not necessarily happen on it."))) : "") +
      note(withLink(t("The trace comes from the GEM Global Active Faults Database and is generalised. To check a house or a lot, use the <a>PHIVOLCS FaultFinder</a>."), "https://faultfinder.phivolcs.dost.gov.ph/")) +
      cta([["/earthquakes", t("See faults and earthquakes on the 3D map →")]]) +
      more([["/faults", t("All active faults →")], ["/strong-earthquakes", t("Strong earthquakes →")]]);
    write(path, { title: t(P.fault.title, { fault: F.name }), heading: F.name, description, article, image: image("earthquakes"),
      data: crumbs([[t("Active faults"), "/faults"], [F.name, path]]) }, {});
  }
  write("/faults", { title: t(P.faults.title), heading: t(P.faults.heading), description: t(P.faults.description), image: image("earthquakes"),
    article: head(t("Active faults"), t(P.faults.heading), t(P.faults.description)) +
      table([t("Fault"), t("Length"), t("Where"), t("Town centres within 10 km")],
        faultPages.map((F) => [a(`/fault/${F.slug}`, F.name), esc(t("about {km} km", { km: Math.round(F.lengthKm) })), F.provinces.slice(0, 3).map(provLink).join(", "), num(F.near.filter((x) => x.km <= 10).length)]), [3]) +
      note(withLink(t("The trace comes from the GEM Global Active Faults Database and is generalised. To check a house or a lot, use the <a>PHIVOLCS FaultFinder</a>."), "https://faultfinder.phivolcs.dost.gov.ph/")) +
      more([["/earthquakes", t("See faults and earthquakes on the 3D map →")], ["/strong-earthquakes", t("Strong earthquakes →")]]),
  }, {});

  // ---------------------------------------------------------------- storms
  for (const S of stormPages) {
    const st = S.st, path = `/typhoon/${S.slug}`, cat = catOf(st), from = fmtDate(st.start.slice(0, 10)), to = fmtDate(st.end.slice(0, 10));
    const heading = t("{category} {name}, {year}", { category: cat, name: S.label, year: st.season });
    const s1 = st.maxWind ? t("{category} {name} was active from {from} to {to}, with peak winds of {speed} km/h.", { category: cat, name: st.name, from, to, speed: Math.round(st.maxWind * KT) })
      : t("{category} {name} was active from {from} to {to}.", { category: cat, name: st.name, from, to });
    const near = S.near[0], nearTown = T[near.ti];
    const s2 = S.nTy ? t("Its centre passed within 100 km of {n} Philippine cities and municipalities at typhoon strength.", { n: S.nTy })
      : S.nTs ? t("Its centre passed within 100 km of {n} Philippine cities and municipalities as a tropical storm.", { n: S.nTs })
      : t("Its centre stayed {km} km or more from every Philippine town. The closest was {town}, {province}.", { km: Math.round(near.km), town: plainName(nearTown.name), province: provOf(nearTown) });
    const s3 = st.local ? t("PAGASA named it {local}.", { local: st.local }) : "";
    const description = [s1, s2].join(" ");
    const pts = st.lat.map((la, i) => [st.lon[i], la]);
    const box = [Math.max(108, Math.min(116.8, ...st.lon)), Math.max(2, Math.min(4.4, ...st.lat)), Math.min(140, Math.max(126.8, ...st.lon)), Math.min(26, Math.max(21.2, ...st.lat))];
    const strong = [];
    for (let i = 0; i < pts.length - 1; i++) if ((st.w[i] ?? 0) >= 64 && (st.w[i + 1] ?? 0) >= 64) strong.push(line([pts[i], pts[i + 1]], "trk ty"));
    const closest = S.near.slice(0, 15);
    const article = head(`${cat} · ${st.season}`, heading, [s1, s2, s3].filter(Boolean).join(" ")) +
      `<div class="art-top">${map(box, () => line(pts, "trk") + strong.join(""), t("Track of {name}. The thick line is where it had typhoon-strength winds.", { name: st.name }))}${facts([
        [t("Peak strength"), esc(cat)],
        st.maxWind ? [t("Peak winds"), esc(kmh(st.maxWind))] : null,
        st.minPres ? [t("Lowest pressure"), esc(`${Math.round(st.minPres)} hPa`)] : null,
        [t("Active"), esc(t("{from} to {to}", { from, to }))],
        st.local ? [t("PAGASA name"), esc(st.local)] : null,
        [t("Closest to a Philippine town"), esc(fmtDate(S.closestDate))],
        [t("Town centres within 100 km of its centre"), num(S.within.length)],
      ])}</div>` +
      section(t("Towns closest to its centre"), table([t("Town"), t("Province"), t("Closest distance"), t("Winds at the centre then")],
        closest.map((x) => [townLink(T[x.ti]), provLink(provOf(T[x.ti])), esc(km(x.km)), x.wind ? esc(kmh(x.wind)) : ""])) +
        note(esc(t("Distances are to the storm's centre. Damaging wind and rain reach much further than the centre.")))) +
      section(t("Provinces it passed"), S.provinces.length ? `<p class="art-inline">${S.provinces.slice(0, 20).map(provLink).join(", ")}</p>` : "") +
      section(t("Other storms of {year}", { year: st.season }), (seasons.get(st.season) ?? []).length > 1 ? list(seasons.get(st.season).filter((o) => o !== S).map(stormLine)) : "") +
      note(esc(t("Track and winds: IBTrACS best-track archive (NOAA). Peak winds are the highest in the record, wherever the storm was at the time."))) +
      cta([[`/typhoons?storm=${encodeURIComponent(st.id)}`, t("Replay the track in 3D →")]]) +
      more([["/storms", t("All storms by year →")], ["/typhoons", t("Typhoon tracker →")]]);
    write(path, { title: t(P.storm.title, { category: cat, name: S.label, year: st.season }), heading, description, article, image: image("typhoons"),
      data: crumbs([[t("Storms by year"), "/storms"], [heading, path]]) }, {});
  }
  const years = [...seasons.keys()].sort((x, y) => y - x);
  write("/storms", { title: t(P.storms.title), heading: t(P.storms.heading), description: t(P.storms.description), image: image("typhoons"),
    article: head(t("Typhoons"), t(P.storms.heading), t(P.storms.description)) +
      years.map((y) => `<section><h2>${y}</h2>${list(seasons.get(y).map(stormLine), "art-list cols")}</section>`).join("") +
      note(esc(t("Track and winds: IBTrACS best-track archive (NOAA). Peak winds are the highest in the record, wherever the storm was at the time."))) +
      more([["/typhoons", t("Typhoon tracker →")], ["/provinces", t("All provinces →")]]),
  }, { lastmod: today });

  // ---------------------------------------------------------------- earthquakes
  const lookQuake = (e, where) => `/earthquakes?${new URLSearchParams({ lat: e.lat, lon: e.lon, depth: e.depth ?? 10, mag: e.mag, time: e.time, where })}`;
  for (const Q of quakePages) {
    const e = Q.e, path = `/earthquake/${e.slug}`, mag = e.mag.toFixed(1), date = fmtDate(Q.date), where = quakeWhere(Q);
    const heading = t("Magnitude {mag} earthquake {where}", { mag, where });
    const s1 = t("A magnitude {mag} earthquake struck {km} km {dir} of {town}, {province}, at {time} Philippine time on {date}.",
      { mag, km: Math.round(Q.near.km), dir: Q.near.dir, town: plainName(Q.near.m.name), province: Q.province, time: clock12(Q.clock), date });
    const s2 = e.depth != null ? t("It was {depth} km deep.", { depth: e.depth }) : "";
    const s3 = !Q.nFelt ? t("It was probably too far from any town to be felt.")
      : Q.nStrong ? t("Shaking was probably felt in about {n} cities and municipalities, and was moderate or stronger in {strong} of them.", { n: num(Q.nFelt), strong: num(Q.nStrong) })
      : t("Shaking was probably felt in about {n} cities and municipalities.", { n: num(Q.nFelt) });
    const description = [s1, s3].join(" ");
    const span = 1.2 + Math.max(0, e.mag - 5) * 0.9, box = [e.lon - span, e.lat - span, e.lon + span, e.lat + span];
    const ex = proj.x(e.lon).toFixed(1), ey = proj.y(e.lat).toFixed(1);
    const article = head(`${t("Earthquake")} · ${date}`, heading, [s1, s2, s3].filter(Boolean).join(" ")) +
      `<div class="art-top">${map(box, (u) => dots(inView(box, 0.4)) +
        [50, 100].map((r) => `<circle class="ring" cx="${ex}" cy="${ey}" r="${(r * proj.perKm(e.lat)).toFixed(1)}"/>`).join("") + `<circle class="epi" cx="${ex}" cy="${ey}" r="${(1.4 * u).toFixed(2)}"/>`,
        t("The epicentre, with rings at 50 and 100 km. Dots are towns."))}${facts([
        [t("Magnitude"), mag],
        e.depth != null ? [t("Depth"), esc(km(e.depth))] : null,
        [t("Date and time"), esc(`${date}, ${clock12(Q.clock)} PHT`)],
        [t("Epicentre"), `${e.lat.toFixed(2)}°N, ${e.lon.toFixed(2)}°E`],
        [t("Located by"), esc(e.source)],
        e.place ? [t("Reported location"), esc(e.place)] : null,
        Q.fault ? [t("Nearest mapped active fault"), `${a(`/fault/${Q.fault.F.slug}`, Q.fault.F.name)} · ${esc(km(Q.fault.km))}`] : null,
        Q.after ? [Q.after.complete ? t("Earthquakes of magnitude 2.5 or more within {km} km in the next 7 days", { km: Q.after.km }) : t("Earthquakes of magnitude 2.5 or more within {km} km since", { km: Q.after.km }),
          Q.after.n ? esc(t("{n}, the largest magnitude {mag}", { n: num(Q.after.n), mag: Q.after.largest.toFixed(1) })) : "0"] : null,
      ])}</div>` +
      section(t("Estimated shaking by town"), Q.felt.length ? table([t("Town"), t("Province"), t("Distance"), t("Estimated intensity")],
        Q.felt.slice(0, 15).map((x) => [townLink(T[x.ti]), provLink(provOf(T[x.ti])), esc(km(x.km)), intensity(x.I)])) +
        note(esc(t("Estimated from magnitude, depth and distance. These are not measured or reported intensities: PHIVOLCS publishes those."))) : "") +
      section(t("Other strong earthquakes within 100 km"), Q.others.length ? list(Q.others.map(quakeLine)) : "") +
      cta([[lookQuake(e, where), t("See it on the 3D map →")]]) +
      more([["/latest-earthquakes", t("Latest earthquakes →")], ["/strong-earthquakes", t("Strong earthquakes →")], ...(provSlug.has(Q.province) ? [[`/province/${provSlug.get(Q.province)}`, `${Q.province} →`]] : [])]);
    write(path, { title: t(Q.offshore ? P.quake.titleOff : P.quake.titleNear, { mag, town: plainName(Q.near.m.name), province: Q.province, date }), heading, description, article,
      image: image("earthquakes"), data: crumbs([[t("Strong earthquakes"), "/strong-earthquakes"], [heading, path]]) }, { lastmod: Q.date >= "2018" ? Q.date : undefined });
  }
  // the latest earthquakes: PHIVOLCS's list for the last 7 days
  {
    const rec = latest.recent, top = topBy(rec, 1, (x, y) => y.r.mag - x.r.mag)[0];
    const updated = new Date(Date.parse(latest.generatedAt) + 8 * 3600e3).toISOString();
    const s1 = !rec.length ? t("PHIVOLCS located no earthquake of magnitude 4 or more in the last 7 days.")
      : t("Earthquakes of magnitude 4 or more located by PHIVOLCS in the last 7 days: {n}.", { n: rec.length });
    const s2 = top ? t("The strongest was magnitude {mag}, {km} km {dir} of {town}, {province}, on {date}.",
      { mag: top.r.mag.toFixed(1), km: Math.round(top.near.km), dir: top.near.dir, town: plainName(top.near.m.name), province: provOf(top.near.m), date: fmtDate(top.r.pht.slice(0, 10)) }) : "";
    const s3 = t("Updated {date}, {time} Philippine time.", { date: fmtDate(updated.slice(0, 10)), time: clock12(updated.slice(11, 16)) });
    const thisYear = quakePages.filter((Q) => Q.date.slice(0, 4) === today.slice(0, 4)).sort((x, y) => (x.e.time < y.e.time ? 1 : -1));
    const article = head(t("Earthquakes"), t(P.latestQuakes.heading), [s1, s2, s3].filter(Boolean).join(" ")) +
      facts([
        [t("Magnitude 2.5 or more, last 24 hours"), num(latest.day)],
        [t("Magnitude 2.5 or more, last 7 days"), num(latest.week)],
        [t("Magnitude 4 or more, last 7 days"), num(rec.length)],
      ]) +
      section(t("Magnitude 4 or more, last 7 days"), rec.length ? table([t("Date and time"), t("Magnitude"), t("Depth"), t("Nearest town")],
        rec.map(({ r, near, Q }) => [`<span class="nw">${esc(fmtDate(r.pht.slice(0, 10)).replace(/ \d{4}$/, ""))}, ${esc(clock12(r.pht.slice(11, 16)))}</span>`,
          Q ? a(`/earthquake/${Q.e.slug}`, r.mag.toFixed(1)) : a(lookQuake({ ...r, depth: Math.round(r.depth) }, plainName(near.m.name)), r.mag.toFixed(1)), `<span class="nw">${esc(km(r.depth))}</span>`,
          `${townLink(near.m)} · ${esc(t("{km} km {dir}", { km: Math.round(near.km), dir: near.dir }))}<small>${esc(r.place)}</small>`])) +
        note(esc(t("Under each town is the location as PHIVOLCS reported it."))) : "") +
      section(t("Strong earthquakes in {year}", { year: today.slice(0, 4) }), thisYear.length ? list(thisYear.slice(0, 40).map(quakeLine)) : "") +
      note(esc(t("Times are Philippine time. The list is refreshed every few hours from PHIVOLCS; for an earthquake in the last minutes, check PHIVOLCS directly."))) +
      cta([["/earthquakes", t("See them on the 3D map →")]]) +
      more([["/strong-earthquakes", t("Strong earthquakes →")], ["/faults", t("Active faults →")]]);
    write("/latest-earthquakes", { title: t(P.latestQuakes.title), heading: t(P.latestQuakes.heading), description: [t(P.latestQuakes.description), s1, s2].filter(Boolean).join(" "), article, image: image("earthquakes") }, { lastmod: today });
  }
  {
    const groups = new Map();
    for (const Q of [...quakePages].sort((x, y) => (x.e.time < y.e.time ? 1 : -1))) {
      const y = Number(Q.date.slice(0, 4)), k = y >= 2018 ? String(y) : `${Math.floor(y / 10) * 10}s`;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(Q);
    }
    write("/strong-earthquakes", { title: t(P.strongQuakes.title), heading: t(P.strongQuakes.heading), description: t(P.strongQuakes.description), image: image("earthquakes"),
      article: head(t("Earthquakes"), t(P.strongQuakes.heading), t(P.strongQuakes.description)) +
        [...groups].map(([k, qs]) => `<section><h2>${esc(k)}</h2>${list(qs.map(quakeLine), "art-list cols")}</section>`).join("") +
        more([["/latest-earthquakes", t("Latest earthquakes →")], ["/faults", t("Active faults →")]]),
    }, { lastmod: today });
  }

  // ---------------------------------------------------------------- what each town's page adds
  const townMore = (m, f, province) => {
    const x = town.get(m.id), name = plainName(m.name);
    const fault = f.fault && faultByRaw.get(f.fault.name);
    const also = [
      provSlug.has(province) ? a(`/province/${provSlug.get(province)}`, t("{province}: hazards by town", { province })) : "",
      fault ? a(`/fault/${fault.slug}`, fault.name) : "",
      f.volcano ? a(`/volcano/${f.volcano.v.slug}`, t("{name} Volcano", { name: f.volcano.v.name })) : "",
    ].filter(Boolean);
    return section(t("Strongest typhoons to pass within 100 km"), x.storms.length ? list(x.storms.map(({ S, km: d, wind }) =>
        `${a(`/typhoon/${S.slug}`, S.label)} <span>${esc(monthYear(S.st.start.slice(0, 10)))} · ${esc(kmh(wind))} · ${esc(t("{km} km away", { km: Math.round(d) }))}</span>`)) : "") +
      section(t("Earthquakes that shook it hardest"), x.quakes.length ? list(x.quakes.map((q) =>
        `${q.Q ? a(`/earthquake/${q.Q.e.slug}`, t("Magnitude {mag}", { mag: q.mag.toFixed(1) })) : esc(t("Magnitude {mag}", { mag: q.mag.toFixed(1) }))} <span>${esc(fmtDate(q.date))} · ${esc(t("{km} km away", { km: Math.round(q.km) }))} · ${esc(t("estimated intensity {level}", { level: ROMAN[Math.max(1, Math.min(10, Math.round(q.I)))] }))}</span>`)) : "") +
      section(t("Large floods that reached this area"), x.floods.length ? `<p>${esc(t("Large floods recorded from 1985 to 2021 whose affected area took in {town}: {n}. The latest:", { town: name, n: x.floods.length }))}</p>` +
        list(x.floods.slice(0, 4).map((e) => { const c = (e.cause ?? "").trim() || "Flood";
          const cause = /^(tropical cyclone|tropical storm|heavy rain|monsoonal rain|torrential rain|typhoon|brief torrential rain|flood)$/i.test(c) ? t(c[0].toUpperCase() + c.slice(1).toLowerCase()) : c;
          return `${a(`/floods?flood=${e.id}`, monthYear(e.began))} <span>${esc(cause)}</span>`; })) : "") +
      section(t("See also"), also.length ? list(also) : "");
  };

  return { townMore, counts: { provinces: provinces.length, faults: faultPages.length, storms: stormPages.length, quakes: quakePages.length } };
}
