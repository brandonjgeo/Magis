import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// base "./" lets the same build run from the portal server, a sub-path or a GitHub Pages project site.
export default defineConfig({
  plugins: [react()],
  base: "./",
  server: { port: 5180, proxy: { "/api": "http://localhost:8790" } },
  build: { target: "es2022", chunkSizeWarningLimit: 2500 },
});
