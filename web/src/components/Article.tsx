import { useEffect } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { routerPath, useArticle } from "../lib/article";
import { t } from "../lib/i18n";

/* Shows a page's prewritten text (see src/lib/article.ts). Its links are plain <a href> in the HTML, so
   a click on one that leads elsewhere in the app is handed to the router: no full page load. */
export function ArticleHtml({ html, className }: { html: string; className?: string }) {
  const navigate = useNavigate();
  const onClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = (e.target as HTMLElement).closest("a");
    if (!a || a.target === "_blank") return;
    const to = routerPath(a.href);
    if (to == null) return;
    e.preventDefault();
    navigate(to);
  };
  return <div className={className} onClick={onClick} dangerouslySetInnerHTML={{ __html: html }} />;
}

/* A reading page: a province, an active fault, a storm, an earthquake, or one of their lists. The text
   comes from the page's own file, written by scripts/articles.mjs. */
export function ArticlePage() {
  const { pathname } = useLocation();
  const { art, done } = useArticle(pathname);
  useEffect(() => { window.scrollTo(0, 0); }, [pathname]);
  useEffect(() => { if (art) document.title = art.title; }, [art]);
  return (
    <div className="art-page" aria-busy={!done}>
      {art ? <ArticleHtml className="art" html={art.html} /> : done && (
        <section className="page-section" style={{ paddingTop: 140 }}>
          <h1 className="method-title">{t("Page not found")}</h1>
          <p>{t("There is no page at this address.")} <Link to="/">{t("Overview")} →</Link></p>
        </section>
      )}
    </div>
  );
}
