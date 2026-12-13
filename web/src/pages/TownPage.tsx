import { useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { provinceOf } from "../lib/air";
import type { Muni } from "../lib/hazards";
import { loadMunis } from "../lib/hazards";
import { t } from "../lib/i18n";
import PAGES from "../lib/pages.json";
import { loadTownSlugs, plainName, provinceSlug } from "../lib/towns";
import { PlacePage } from "./PlacePage";

/* Every city and municipality has its own address, /town/<slug> (pipeline/towns.py), so each can be
   found by search engines. The page itself is the area lookup, opened on that town. */

export function TownPage() {
  const { slug = "" } = useParams();
  const [slugs, setSlugs] = useState<Record<string, number> | null>(null);
  useEffect(() => { loadTownSlugs().then(setSlugs).catch(() => setSlugs({})); }, []);
  if (!slugs) return null;
  const id = slugs[slug.toLowerCase()];
  if (!id) {
    return (
      <section className="page-section" style={{ paddingTop: 140 }}>
        <h1 className="method-title">{t("Town not found")}</h1>
        <p>{t("There is no town at this address.")} <Link to="/towns">{t("All cities and municipalities →")}</Link></p>
      </section>
    );
  }
  return <PlacePage key={id} townId={id} townSlug={slug.toLowerCase()} />;
}

/* /towns: every city and municipality by province, linking to each town's page. */
export function TownsIndex() {
  const [slugs, setSlugs] = useState<Record<string, number> | null>(null);
  const [munis, setMunis] = useState<Map<number, Muni> | null>(null);
  useEffect(() => {
    document.title = t(PAGES.towns.title);
    window.scrollTo(0, 0);
    loadTownSlugs().then(setSlugs).catch(() => setSlugs({}));
    loadMunis().then(setMunis);
  }, []);
  const groups = useMemo(() => {
    if (!slugs || !munis) return [];
    const bySlug = Object.entries(slugs).map(([s, id]) => ({ s, m: munis.get(id) })).filter((x): x is { s: string; m: Muni } => !!x.m);
    const by = new Map<string, { s: string; m: Muni }[]>();
    for (const x of bySlug) {
      const p = provinceOf(x.m);
      by.set(p, [...(by.get(p) ?? []), x]);
    }
    return [...by.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([p, xs]) => [p, xs.sort((a, b) => plainName(a.m.name).localeCompare(plainName(b.m.name)))] as const);
  }, [slugs, munis]);
  return (
    <div className="method">
      <section className="page-section" style={{ paddingTop: 120 }}>
        <div className="eyebrow">{t("Cities and municipalities")}</div>
        <h1 className="method-title">{t(PAGES.towns.heading)}</h1>
        <p className="lede wide">{t(PAGES.towns.description)}</p>
        <div className="towns-index">
          {groups.map(([p, xs]) => (
            <div key={p} className="towns-prov">
              <h2>{xs.every((x) => x.m.province) ? <Link to={`/province/${provinceSlug(p)}`}>{p}</Link> : p}</h2>
              <ul>{xs.map(({ s, m }) => <li key={s}><Link to={`/town/${s}`}>{plainName(m.name)}</Link></li>)}</ul>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
