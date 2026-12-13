import { useEffect, useState } from "react";
import { ROUTER_BASE } from "./i18n";

/* The page's own text. Every page file carries its text as plain HTML in <article data-article>
   (scripts/route-pages.mjs and scripts/articles.mjs), so search engines and link previews can read it
   without running the app. The reading pages (a province, a fault, a storm, an earthquake) and a town's
   dossier show that same HTML instead of building it a second time in the browser: what a visitor
   reads and what a search engine indexes are then the same words and the same links.

   The text of the page the visitor arrived on is kept before React replaces it. Moving to another
   page inside the app fetches that page's file and takes the text from it. */

export interface Article { html: string; title: string }

/** "" for English at the root, "/tl" or "/ceb" otherwise (plus the site's base path, if it has one) */
const base = ROUTER_BASE.replace(/\/$/, "");
const clean = (path: string) => (path.length > 1 ? path.replace(/\/$/, "") : path);

/** An address on this site, in this language, as a path for the router ("/fault/west-valley-fault").
    Null for another site or another language: those are ordinary links. */
export function routerPath(href: string): string | null {
  let u: URL;
  try { u = new URL(href, window.location.href); } catch { return null; }
  if (u.origin !== window.location.origin) return null;
  if (base && u.pathname !== base && !u.pathname.startsWith(`${base}/`)) return null;
  const path = u.pathname.slice(base.length) || "/";
  if (/^\/(tl|ceb)(\/|$)/.test(path)) return null;
  return `${path}${u.search}${u.hash}`;
}

const cache = new Map<string, Promise<Article | null>>();
/** True if the document is the page for `path`: its canonical address says so. An address with no page of
    its own is answered with another page (the not-found page, or the home page on a development server). */
const isPageFor = (doc: Document, path: string) => {
  const canon = doc.querySelector('link[rel="canonical"]')?.getAttribute("href");
  if (!canon) return false;
  try { return clean(new URL(canon).pathname) === clean(`${base}${path}`); } catch { return false; }
};

/** Call once, before React starts: keeps the text this page's file came with. */
export function keepInitialArticle(): void {
  const el = document.querySelector("#root [data-article]");
  const path = routerPath(window.location.pathname);
  if (el && path != null && isPageFor(document, path)) cache.set(clean(path), Promise.resolve({ html: el.innerHTML, title: document.title }));
}

/** The text of the page at a router path, or null if there is no such page. */
export function loadArticle(path: string): Promise<Article | null> {
  const key = clean(path);
  let p = cache.get(key);
  if (!p) {
    p = fetch(`${base}${key}`, { headers: { Accept: "text/html" } }).then(async (r) => {
      if (!r.ok) return null;
      const doc = new DOMParser().parseFromString(await r.text(), "text/html");
      const el = doc.querySelector("[data-article]");
      return el && isPageFor(doc, key) ? { html: el.innerHTML, title: doc.title } : null;
    }).catch(() => null);
    cache.set(key, p);
    p.then((a) => { if (!a) cache.delete(key); }); // a failed load can be tried again
  }
  return p;
}

/** The text for a path; `done` turns true once it has loaded or is known to be missing. */
export function useArticle(path: string | null): { art: Article | null; done: boolean } {
  const [loaded, setLoaded] = useState<{ path: string; art: Article | null } | null>(null);
  useEffect(() => {
    if (!path) return;
    let live = true;
    loadArticle(path).then((art) => { if (live) setLoaded({ path, art }); });
    return () => { live = false; };
  }, [path]);
  if (!path) return { art: null, done: true };
  return loaded && loaded.path === path ? { art: loaded.art, done: true } : { art: null, done: false };
}

/** A town's text in two parts: its heading and summary, and the sections under them. */
export function splitArticle(html: string): { head: string; more: string } {
  const tpl = document.createElement("template");
  tpl.innerHTML = html;
  return { head: tpl.content.querySelector("[data-head]")?.outerHTML ?? "", more: tpl.content.querySelector("[data-more]")?.innerHTML ?? "" };
}
