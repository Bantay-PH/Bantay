import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { ROUTER_BASE, loadLanguage, redirectToPreferredLanguage } from "./lib/i18n";
import "./styles.css";
import "./components.css";
import "./mobile.css";

// A deploy replaces the script files. A page opened just before or during one can then ask for a
// file that is gone, or not there yet, and would stay blank; Vite reports that as
// vite:preloadError. Reload to pick up the current files: at once the first time, after a pause
// the second (a deploy takes a moment to reach every server), and not a third time within a
// minute, so a file that is really missing cannot cause a reload loop.
const RELOADS_KEY = "bantay.scriptReloads";
let reloading = false;
window.addEventListener("vite:preloadError", () => {
  if (reloading) return;
  try {
    const recent = (JSON.parse(sessionStorage.getItem(RELOADS_KEY) ?? "[]") as number[]).filter((at) => Date.now() - at < 60_000);
    if (recent.length >= 2) return;
    sessionStorage.setItem(RELOADS_KEY, JSON.stringify([...recent, Date.now()]));
    reloading = true;
    window.setTimeout(() => window.location.reload(), recent.length ? 5000 : 0);
  } catch {
    // storage blocked: a retry cannot be told from a loop, so the page is left as it is
  }
});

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
