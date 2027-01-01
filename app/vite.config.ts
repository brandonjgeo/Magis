import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { readFileSync } from "node:fs";

// The About dialog shows the LICENSE file word for word, so the two can never differ.
const LICENSE = readFileSync(new URL("../LICENSE", import.meta.url), "utf8");

// Tauri expects a fixed port and does not need the browser auto-opened.
export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: { port: 1420, strictPort: true },
  envPrefix: ["VITE_", "TAURI_ENV_"],
  define: { __MAGIS_LICENSE__: JSON.stringify(LICENSE) },
  build: { target: "es2022", chunkSizeWarningLimit: 2500 },
});
