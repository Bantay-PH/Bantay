// After a deploy: tell the search engines that take IndexNow (Bing, Yandex, Seznam, Naver and others)
// which pages are new or changed, by comparing the sitemap that was live before the deploy with the
// one just published. Google does not take IndexNow; it reads the sitemap.
//
//   node scripts/indexnow.mjs <old sitemap file, may be missing or empty> <new sitemap file>
//
// The key is not a secret: IndexNow checks that it is served at https://bantayph.app/<key>.txt.
import { existsSync, readFileSync } from "node:fs";

const KEY = "4682a0bd69f2ede336c5d96f0c1ae370";
const HOST = "bantayph.app";
const [oldFile, newFile] = process.argv.slice(2);
const read = (f) => {
  if (!f || !existsSync(f)) return new Map();
  const xml = readFileSync(f, "utf8");
  return new Map([...xml.matchAll(/<url><loc>([^<]+)<\/loc>(?:<lastmod>([^<]+)<\/lastmod>)?<\/url>/g)].map((m) => [m[1], m[2] ?? ""]));
};
const before = read(oldFile), after = read(newFile);
const changed = [...after].filter(([url, mod]) => !before.has(url) || before.get(url) !== mod).map(([url]) => url)
  .filter((url) => new URL(url).host === HOST);
if (!changed.length) { console.log("indexnow: no new or changed pages"); process.exit(0); }
// IndexNow checks the key file on the live site, and a deploy takes a minute or two to reach every
// server: wait until the key is being served (at most 3 minutes) before submitting.
if (!process.env.INDEXNOW_DRY) {
  for (let i = 0; i < 18; i++) {
    const ok = await fetch(`https://${HOST}/${KEY}.txt`, { cache: "no-store" }).then((r) => r.ok && r.text()).then((x) => x && x.trim() === KEY).catch(() => false);
    if (ok) break;
    await new Promise((r) => setTimeout(r, 10000));
  }
}
for (let i = 0; i < changed.length; i += 10000) { // the API takes up to 10,000 addresses per request
  const urlList = changed.slice(i, i + 10000);
  if (process.env.INDEXNOW_DRY) { console.log(`indexnow (dry run): would submit ${urlList.length}, e.g. ${urlList.slice(0, 3).join(" ")}`); continue; }
  const r = await fetch("https://api.indexnow.org/indexnow", {
    method: "POST", headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify({ host: HOST, key: KEY, keyLocation: `https://${HOST}/${KEY}.txt`, urlList }),
  });
  // 200 and 202 are success; anything else is reported but does not fail the deploy
  console.log(`indexnow: ${urlList.length} pages submitted, HTTP ${r.status}`);
  if (r.status >= 300) console.log(`::warning title=IndexNow::HTTP ${r.status} ${(await r.text()).slice(0, 200)}`);
}
