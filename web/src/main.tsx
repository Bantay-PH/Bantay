import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { keepInitialArticle } from "./lib/article";
import { ROUTER_BASE, loadLanguage, redirectToPreferredLanguage } from "./lib/i18n";
import "./styles.css";
import "./components.css";
import "./mobile.css";

// A script file that fails to load (during a deploy, say) is retried by reloading the page: see
// the first script in index.html, which has to run before this file exists.

// The page file carries its own text for search engines; keep it before React replaces it, because the
// reading pages and the town dossier show that same text (src/lib/article.ts).
keepInitialArticle();

// The language comes from the address (/tl/..., /ceb/...). Its dictionary is loaded before the
// first render, so the page never shows English first and then switches.
if (!redirectToPreferredLanguage()) {
  // The app is imported only after the dictionary has loaded: labels defined at module level
  // (level names, categories, glossary) are translated as their modules are evaluated.
  loadLanguage().then(() => import("./App")).then(({ default: App }) => {
    createRoot(document.getElementById("root")!).render(
      // StrictMode is omitted: its double-mount races drei <Html> portals inside the WebGL canvas.
      <BrowserRouter basename={ROUTER_BASE}>
        <App />
      </BrowserRouter>,
    );
  });
}
