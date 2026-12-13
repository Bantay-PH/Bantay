import react from "@vitejs/plugin-react";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { defineConfig, type Plugin } from "vite";

/* The hazard card (/embed) and its data, and the area lookup's national benchmarks, are written by the
   build (scripts/route-pages.mjs), not by the dev server. While developing, serve them from the last build
   in dist/, so the /widgets preview and the national comparison work; without a build, say how to get one
   instead of falling through to the app. */
function embedFromLastBuild(): Plugin {
  const dist = join(__dirname, "dist");
  return {
    name: "embed-from-last-build",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = (req.url ?? "").split("?")[0];
        const file = path === "/embed" || path === "/embed.html" ? join(dist, "embed.html")
          : path.startsWith("/data/embed/") || path === "/data/benchmarks.json" ? join(dist, path.slice(1)) : null;
        if (!file) return next();
        if (!existsSync(file)) {
          res.statusCode = 503;
          res.setHeader("Content-Type", "text/html; charset=utf-8");
          res.end(`<p style="font:14px system-ui;color:#999;padding:16px">The hazard card is made by the build. Run <code>npm run build</code> once, then reload.</p>`);
          return;
        }
        res.setHeader("Content-Type", file.endsWith(".json") ? "application/json" : "text/html; charset=utf-8");
        res.setHeader("Cache-Control", "no-store");
        res.end(readFileSync(file));
      });
    },
  };
}

// BASE_PATH lets the site live under a sub-path (e.g. GitHub Pages /<repo>/).
export default defineConfig({
  base: process.env.BASE_PATH ?? "/",
  plugins: [react(), embedFromLastBuild()],
  build: {
    chunkSizeWarningLimit: 1600,
    rollupOptions: {
      output: {
        manualChunks: (id) => {
          if (id.includes("node_modules/three/")) return "three";
          if (id.includes("@react-three") || id.includes("postprocessing")) return "r3f";
        },
      },
    },
  },
});
