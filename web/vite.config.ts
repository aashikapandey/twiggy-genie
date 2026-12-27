/**
 * Builds the web page into web/dist. The proxy is only used while developing (npm run dev:web).
 */
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  build: { outDir: "dist", emptyOutDir: true },
  server: { port: 5173, proxy: { "/api": "http://localhost:3000", "/mcp": "http://localhost:3000" } },
});
