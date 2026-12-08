import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { provinceOf } from "../lib/air";
import type { VolcanoSummary } from "../lib/data";
import { loadVolcanoes } from "../lib/data";
import type { Muni } from "../lib/hazards";
import { loadMunis } from "../lib/hazards";
import { t } from "../lib/i18n";
import PAGES from "../lib/pages.json";
import { loadTownSlugs, plainName } from "../lib/towns";

/* /widgets: build the code for a hazard card (web/scripts/embed.html) that any website can paste in.
   The code is an iframe with the card, and a plain link under it. */

const SITE = "https://bantayph.app";
type Kind = "town" | "volcano";
type Strings = Record<string, { linkTown: string; linkVolcano: string }>;
const HEIGHT: Record<Kind, number> = { town: 232, volcano: 210 };
const fold = (x: string) => x.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const fill = (s: string, v: Record<string, string>) => s.replace(/\{(\w+)\}/g, (m, k) => v[k] ?? m);
const escAttr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

export function WidgetsPage() {
  const [params] = useSearchParams();
  const [slugs, setSlugs] = useState<Record<string, number> | null>(null);
  const [munis, setMunis] = useState<Map<number, Muni> | null>(null);
  const [volcanoes, setVolcanoes] = useState<VolcanoSummary[]>([]);
  const [strings, setStrings] = useState<Strings | null>(null);
  const [kind, setKind] = useState<Kind>(params.get("volcano") ? "volcano" : "town");
  const [town, setTown] = useState(params.get("town") ?? "marikina");
  const [volcano, setVolcano] = useState(params.get("volcano") ?? "mayon");
  const [lang, setLang] = useState(["en", "tl", "ceb"].includes(params.get("lang") ?? "") ? params.get("lang")! : "en");
  const [theme, setTheme] = useState<"dark" | "light">("dark");
  const [q, setQ] = useState("");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    document.title = t(PAGES.widgets.title);
    window.scrollTo(0, 0);
    loadTownSlugs().then(setSlugs).catch(() => setSlugs({}));
    loadMunis().then(setMunis);
    loadVolcanoes().then((v) => setVolcanoes([...v].sort((a, b) => Number(b.monitored) - Number(a.monitored) || a.name.localeCompare(b.name)))).catch(() => null);
    fetch(`${import.meta.env.BASE_URL}data/embed/strings.json`).then((r) => r.json()).then(setStrings).catch(() => null);
  }, []);

  const townList = useMemo(() => (slugs && munis ? Object.entries(slugs).map(([s, id]) => ({ s, m: munis.get(id) }))
    .filter((x): x is { s: string; m: Muni } => !!x.m && x.m.lat != null) : []), [slugs, munis]);
  const label = (x: { s: string; m: Muni }) => {
    const dup = townList.filter((y) => y.m.name === x.m.name).length > 1;
    return dup ? `${plainName(x.m.name)}, ${provinceOf(x.m)}` : plainName(x.m.name);
  };
  const chosenTown = townList.find((x) => x.s === town);
  const found = useMemo(() => {
    const s = fold(q.trim());
    if (s.length < 2) return [];
    return townList.filter((x) => fold(plainName(x.m.name)).startsWith(s) || fold(x.m.name).includes(` ${s}`)).slice(0, 8);
  }, [q, townList]);
  const chosenVolcano = volcanoes.find((v) => v.slug === volcano);

  const query = new URLSearchParams({ [kind]: kind === "town" ? town : volcano, ...(lang !== "en" ? { lang } : {}), ...(theme === "light" ? { theme } : {}) });
  const src = `${SITE}/embed?${query}`;
  const pagePath = `${lang === "en" ? "" : `/${lang}`}/${kind}/${kind === "town" ? town : volcano}`;
  const L = strings?.[lang];
  const linkText = kind === "town"
    ? fill(L?.linkTown ?? "{town}: flood, landslide, typhoon and earthquake risk", { town: chosenTown ? label(chosenTown) : town })
    : fill(L?.linkVolcano ?? "{name} Volcano: alert level and eruption risk", { name: chosenVolcano?.name ?? volcano });
  const code = `<iframe src="${src}" title="${escAttr(linkText)}" width="100%" height="${HEIGHT[kind]}" style="max-width:420px;border:0;border-radius:12px" loading="lazy"></iframe>
<p style="margin:4px 0 0;font-size:13px"><a href="${SITE}${pagePath}">${escAttr(linkText)}</a> · BANTAY</p>`;

  const copy = async () => {
    try { await navigator.clipboard.writeText(code); setCopied(true); setTimeout(() => setCopied(false), 1800); } catch { /* the code stays selectable */ }
  };

  return (
    <div className="method widgets">
      <section className="page-section" style={{ paddingTop: 120 }}>
        <div className="eyebrow">{t("For websites")}</div>
        <h1 className="method-title">{t(PAGES.widgets.heading)}</h1>
        <p className="lede wide">{t("A small card with a town's flood and landslide ratings, or a volcano's current alert level, for your own website: a council, school, resort, property listing or news page. It is free, updates itself, and loads nothing but the card: no ads, no cookies, no tracking.")}</p>

        <div className="wg-grid">
          <div className="wg-controls">
            <div className="seg">
              <button className={kind === "town" ? "on" : ""} onClick={() => setKind("town")}>{t("A town")}</button>
              <button className={kind === "volcano" ? "on" : ""} onClick={() => setKind("volcano")}>{t("A volcano")}</button>
            </div>
            {kind === "town" ? (
              <div className="wg-field">
                <label htmlFor="wg-town">{t("Town or city")}</label>
                <input id="wg-town" className="search" value={q} placeholder={chosenTown ? label(chosenTown) : t("Search a city, town or municipality…")}
                  onChange={(e) => setQ(e.target.value)} />
                {found.length > 0 && (
                  <ul className="wg-found">
                    {found.map((x) => <li key={x.s}><button onClick={() => { setTown(x.s); setQ(""); }}>{label(x)}<small className="faint"> · {provinceOf(x.m)}</small></button></li>)}
                  </ul>
                )}
              </div>
            ) : (
              <div className="wg-field">
                <label htmlFor="wg-volcano">{t("Volcano")}</label>
                <select id="wg-volcano" className="search" value={volcano} onChange={(e) => setVolcano(e.target.value)}>
                  {volcanoes.map((v) => <option key={v.slug} value={v.slug}>{t("{name} Volcano", { name: v.name })}{v.monitored ? "" : ` (${t("not monitored")})`}</option>)}
                </select>
              </div>
            )}
            <div className="wg-field">
              <label>{t("Language")}</label>
              <div className="seg">
                {([["en", "English"], ["tl", "Tagalog"], ["ceb", "Bisaya"]] as const).map(([c, n]) => (
                  <button key={c} className={lang === c ? "on" : ""} onClick={() => setLang(c)}>{n}</button>
                ))}
              </div>
            </div>
            <div className="wg-field">
              <label>{t("Look")}</label>
              <div className="seg">
                <button className={theme === "dark" ? "on" : ""} onClick={() => setTheme("dark")}>{t("Dark")}</button>
                <button className={theme === "light" ? "on" : ""} onClick={() => setTheme("light")}>{t("Light")}</button>
              </div>
            </div>
          </div>

          <div className="wg-preview">
            <div className="eyebrow">{t("Preview")}</div>
            <div className={`wg-frame ${theme}`}>
              <iframe key={src} src={`${import.meta.env.BASE_URL}embed?${query}`} title={linkText} width="100%" height={HEIGHT[kind]} style={{ maxWidth: 420, border: 0, borderRadius: 12, display: "block" }} />
              <p style={{ margin: "4px 0 0", fontSize: 13 }}><a href={`${SITE}${pagePath}`}>{linkText}</a> · BANTAY</p>
            </div>
            <div className="eyebrow" style={{ marginTop: 18 }}>{t("Code to paste into your page")}</div>
            <textarea className="wg-code" readOnly value={code} onFocus={(e) => e.currentTarget.select()} rows={5} />
            <button className="btn" onClick={copy}>{copied ? t("Copied") : t("Copy the code")}</button>
            <p className="faint" style={{ fontSize: 12.5, marginTop: 14 }}>{t("Keep the link under the card: it tells your readers where the figures come from. The card is a summary from public data, not an official warning: for advisories, follow PHIVOLCS and PAGASA.")}</p>
          </div>
        </div>
      </section>
    </div>
  );
}
