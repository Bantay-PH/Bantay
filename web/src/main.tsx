import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import App from "./App";
import "./styles.css";
import "./components.css";
import "./mobile.css";

createRoot(document.getElementById("root")!).render(
  // StrictMode is omitted: its double-mount races drei <Html> portals inside the WebGL canvas.
  <BrowserRouter basename={import.meta.env.BASE_URL}>
    <App />
  </BrowserRouter>,
);
