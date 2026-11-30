import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// BASE_PATH lets the site live under a sub-path (e.g. GitHub Pages /<repo>/).
export default defineConfig({
  base: process.env.BASE_PATH ?? "/",
  plugins: [react()],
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
