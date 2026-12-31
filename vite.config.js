import { defineConfig } from "vite";

// NOAA's Aviation Weather Center API sends no CORS headers, and OpenSky only allows its own
// origin, so browsers cannot call either API directly. In dev/preview the web engine calls
// /awc/* and /opensky/* and Vite proxies them; inside the iOS app the native bridge fetches
// the same URLs with URLSession (see Weather.js and GlobeEngine.js).
const proxy = {
  "/awc": {
    target: "https://aviationweather.gov",
    changeOrigin: true,
    rewrite: (p) => p.replace(/^\/awc/, "/api/data"),
  },
  "/opensky": {
    target: "https://opensky-network.org",
    changeOrigin: true,
    rewrite: (p) => p.replace(/^\/opensky/, "/api"),
  },
};

// RMFS web engine. The build output goes straight into the iOS app bundle,
// where the embedded local HTTP server serves it to the WKWebView.
export default defineConfig({
  base: "./",
  publicDir: "public",
  server: {
    host: "0.0.0.0",
    port: 3000,
    strictPort: false,
    proxy,
  },
  preview: {
    host: "0.0.0.0",
    port: 4173,
    proxy,
  },
  build: {
    outDir: "ios/RMFS/Resources/Web",
    emptyOutDir: true,
    target: "es2020",
    sourcemap: false,
    chunkSizeWarningLimit: 6000,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("node_modules/cesium")) return "cesium";
          if (id.includes("node_modules/three")) return "three";
        },
      },
    },
  },
  test: {
    include: ["tests/**/*.test.mjs"],
    environment: "node",
  },
});
