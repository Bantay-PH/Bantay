import { useLocation } from "react-router-dom";
import { LANG, LANGS, langHref, rememberLanguage, t, type Lang } from "../lib/i18n";

const SHORT: Record<Lang, string> = { en: "EN", tl: "TL", ceb: "BIS" };

/* Language links. Each language has its own address (/tl/..., /ceb/...), so these are ordinary
   links to the same page in the other language; the choice is remembered for later visits. */
export function LangSwitch() {
  useLocation(); // re-render on navigation so the links follow the page being shown
  return (
    <div className="lang-switch" role="group" aria-label={t("Language")}>
      {LANGS.map((l) => (
        <a key={l.code} href={langHref(l.code)} hrefLang={l.code} lang={l.code} className={l.code === LANG ? "on" : undefined}
          aria-current={l.code === LANG ? "true" : undefined} data-tip={l.name} onClick={() => rememberLanguage(l.code)}>
          {SHORT[l.code]}
        </a>
      ))}
    </div>
  );
}
