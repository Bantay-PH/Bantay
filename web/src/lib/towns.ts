/* Web addresses of the cities and municipalities (pipeline/towns.py). */

/** A town as people write and search it: "City of Marikina" -> "Marikina City" (as in scripts/route-pages.mjs). */
export const plainName = (n: string) => n.replace(/^City of (.+)$/, "$1 City");

/** The address of a province's page, /province/<slug>, from its name (as slugify in scripts/articles.mjs). */
export const provinceSlug = (name: string) => name.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
  .replace(/\(.*?\)/g, " ").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

let slugsP: Promise<Record<string, number>> | null = null;
export function loadTownSlugs(): Promise<Record<string, number>> {
  if (!slugsP) {
    slugsP = fetch(`${import.meta.env.BASE_URL}data/admin/slugs.json`).then((r) => {
      if (!r.ok) throw new Error(`slugs: ${r.status}`);
      return r.json();
    }).then((d: { slugs: Record<string, number> }) => d.slugs);
    slugsP.catch(() => { slugsP = null; });
  }
  return slugsP;
}
