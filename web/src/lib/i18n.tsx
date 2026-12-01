import { Fragment, type ReactNode } from "react";

/* Languages. English is the source: every piece of text is written in English in the code and
   looked up in the active language's dictionary (src/i18n/<lang>.json, keyed by the English text).
   Anything not translated yet falls back to English.

   The language comes from the first part of the address (/tl/earthquakes, /ceb/earthquakes), so
   each language has its own pages for search engines and shared links. It is fixed for the life of
   the page; switching language loads the same page under the other prefix.

   Conventions (scripts/i18n-check.mjs relies on them):
     t("Latest observations")                          a label
     t("{n} towns expect heavy rain", { n })           values go in as {name}, never by gluing pieces
     tx("Felt in <b>{n} towns</b>", { n })             a sentence with markup or elements inside it
     tk("High")                                        marks a constant; show it later with t(value)
     t("Light @rain"), t("Light @shaking")             one English word, two meanings: the part after
                                                       " @" tells translators which; it is never shown
   The first argument is always a plain double-quoted string. One key is one whole phrase or
   sentence: word order differs between languages, so sentences are never assembled from parts. */

export type Lang = "en" | "tl" | "ceb";
export const LANGS: { code: Lang; name: string }[] = [
  { code: "en", name: "English" },
  { code: "tl", name: "Tagalog" },
  { code: "ceb", name: "Bisaya" },
];

const BASE = import.meta.env.BASE_URL; // "/" in production
const PREF_KEY = "bantay.lang";

function split(pathname: string): { lang: Lang; path: string } {
  const rest = pathname.startsWith(BASE) ? pathname.slice(BASE.length) : pathname.replace(/^\//, "");
  const m = rest.match(/^(tl|ceb)(?:\/(.*))?$/);
  return m ? { lang: m[1] as Lang, path: m[2] ?? "" } : { lang: "en", path: rest };
}

export const LANG: Lang = split(window.location.pathname).lang;
/** basename for the router: every in-app link stays inside the current language */
export const ROUTER_BASE = LANG === "en" ? BASE : `${BASE}${LANG}`;

/** The address of the page being shown, in another language. */
export function langHref(lang: Lang): string {
  const { path } = split(window.location.pathname);
  return `${BASE}${lang === "en" ? "" : `${lang}/`}${path}${window.location.search}${window.location.hash}`;
}

/** Remember the visitor's choice, so a plain (English) link later opens in their language. */
export function rememberLanguage(lang: Lang): void {
  try { localStorage.setItem(PREF_KEY, lang); } catch { /* storage blocked: the address still decides */ }
}

/** On an English address, move a visitor who chose another language to that language. True if redirecting. */
export function redirectToPreferredLanguage(): boolean {
  if (LANG !== "en") return false;
  let pref: string | null = null;
  try { pref = localStorage.getItem(PREF_KEY); } catch { /* ignore */ }
  if (pref !== "tl" && pref !== "ceb") return false;
  window.location.replace(langHref(pref));
  return true;
}

let dict: Record<string, string> = {};

/** The text for a key: its translation, else the English with any " @context" note removed. */
function lookup(key: string): string {
  const hit = dict[key];
  if (hit !== undefined) return hit;
  const at = key.lastIndexOf(" @");
  if (at < 0 || !/^\w+$/.test(key.slice(at + 2))) return key;
  const bare = key.slice(0, at);
  return dict[bare] ?? bare;
}

/** Load the active language's dictionary; call once before the first render. */
export async function loadLanguage(): Promise<void> {
  document.documentElement.lang = LANG;
  try {
    if (LANG === "tl") dict = (await import("../i18n/tl.json")).default as Record<string, string>;
    else if (LANG === "ceb") dict = (await import("../i18n/ceb.json")).default as Record<string, string>;
  } catch {
    dict = {}; // the page still works, in English
  }
}

type Vars = Record<string, string | number>;

/** Translate a phrase; {name} placeholders are filled from `vars`. */
export function t(key: string, vars?: Vars): string {
  const s = lookup(key);
  return vars ? s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m)) : s;
}

/** Marks a constant for translation without translating it here; show it with t(value). */
export const tk = (key: string): string => key;

type Slot = (children: ReactNode) => ReactNode;
const BASIC: Record<string, Slot> = {
  b: (c) => <b>{c}</b>, i: (c) => <i>{c}</i>, em: (c) => <em>{c}</em>, strong: (c) => <strong>{c}</strong>,
};

/**
 * Translate a sentence that has elements inside it. <b>, <i>, <em> and <strong> work as written;
 * any other <name>…</name> is rendered by `slots[name]` (a link, a styled span). {name} placeholders
 * take text, numbers or elements from `vars`.
 */
export function tx(key: string, vars: Record<string, ReactNode> = {}, slots: Record<string, Slot> = {}): ReactNode {
  const tokens = lookup(key).split(/(<\/?\w+>|\{\w+\})/).filter((x) => x !== "");
  let i = 0;
  const parse = (until?: string): ReactNode[] => {
    const out: ReactNode[] = [];
    while (i < tokens.length) {
      const tok = tokens[i++];
      const open = /^<(\w+)>$/.exec(tok), close = /^<\/(\w+)>$/.exec(tok), v = /^\{(\w+)\}$/.exec(tok);
      if (close) {
        if (close[1] === until) return out;
        out.push(tok); // a closing tag with no opener: show it as text
      } else if (open && (slots[open[1]] ?? BASIC[open[1]])) {
        const render = slots[open[1]] ?? BASIC[open[1]];
        out.push(<Fragment key={out.length}>{render(parse(open[1]))}</Fragment>);
      } else if (v && v[1] in vars) {
        out.push(<Fragment key={out.length}>{vars[v[1]]}</Fragment>);
      } else {
        out.push(tok);
      }
    }
    return out;
  };
  return <>{parse()}</>;
}
