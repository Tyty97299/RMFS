#!/usr/bin/env node
/**
 * RMFS evidence capture.
 *
 * Serves the built web app (ios/RMFS/Resources/Web, or --web-dir), opens headless
 * Chromium at an iPhone 15 Pro landscape viewport (852 x 393 CSS px, DPR 3 =
 * 2556 x 1179 PNG, touch on, mobile user agent) and writes the seven scenes from
 * docs/REALISM-BAR.md section 6 into docs/screenshots/.
 *
 * Scenes are driven through window.__RMFS_CAPTURE__ (see src/main.js): fixed
 * synthetic weather, fixed local time, fixed aircraft and camera, then tiles
 * must stop changing for 2 s before the PNG is taken.
 *
 * Usage: node scripts/capture-screens.mjs [--out docs/screenshots] [--only s1,s2]
 *                                         [--stats path.json] [--tile-timeout 120000]
 */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function arg(name, fallback = null) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const OUT_DIR = path.resolve(ROOT, arg("out", "docs/screenshots"));
const WEB_DIR = path.resolve(ROOT, arg("web-dir", "ios/RMFS/Resources/Web"));
const STATS_PATH = arg("stats", null);
const ONLY = (arg("only", "") || "").split(",").map((s) => s.trim()).filter(Boolean);
const TILE_TIMEOUT_MS = Number(arg("tile-timeout", "120000"));
const QUIET_MS = 2000;

export const VIEWPORT = { width: 852, height: 393 }; // iPhone 15 Pro landscape CSS px
export const DEVICE_SCALE_FACTOR = 3;              // -> 2556 x 1179 device px
const USER_AGENT = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";

/** The seven required scenes. Times are local at LOWI (Europe/Vienna, UTC+2 in June). */
export const SCENES = [
  {
    id: "s1", file: "s1-lowi-golden-hour.png",
    desc: "Final RWY 08, 3 nm out, 3,000 ft, 18:10 local, chase view",
    mode: "final3", dep: "LOWI", arr: "LOWI", camera: "chase", weather: "clear",
    timePreset: "dusk", timeLocal: "2026-06-21T18:10:00+02:00",
    orbit: { yaw: 0.5, pitch: 0.13, dist: 92 }, frozen: true,
    teleport: { distNm: 3, altAglFt: 1093, iasKt: 138 }, // 3,000 ft MSL (LOWI is 1,907 ft)
  },
  {
    id: "s2", file: "s2-lowi-apron-chase.png",
    desc: "LOWI apron, chase view close to aircraft, 09:00 local",
    mode: "gate", dep: "LOWI", arr: "LOWI", camera: "chase", weather: "clear",
    timePreset: "day", timeLocal: "2026-06-21T09:00:00+02:00",
    orbit: { yaw: 0.72, pitch: 0.06, dist: 48 }, frozen: true,
  },
  {
    id: "s3", file: "s3-cockpit-cruise.png",
    desc: "Cockpit view at 2,000 ft AGL over the Inn valley, 13:00 local",
    mode: "final3", dep: "LOWI", arr: "LOWI", camera: "cockpit", weather: "clear",
    timePreset: "day", timeLocal: "2026-06-21T13:00:00+02:00",
    frozen: true, teleport: { distNm: 4, altAglFt: 2000, iasKt: 150 },
  },
  {
    id: "s4", file: "s4-runway-closeup.png",
    desc: "2 m above RWY 08 threshold, looking down the runway",
    mode: "gate", dep: "LOWI", arr: "LOWI", camera: "free", weather: "clear",
    timePreset: "day", timeLocal: "2026-06-21T13:00:00+02:00",
    frozen: true, cameraAt: { alongM: 2, crossM: 0, altAglM: 2.0, pitchDeg: -2.5, fovDeg: 55 },
  },
  {
    id: "s5", file: "s5-night-approach.png",
    desc: "Night approach RWY 08, 2 nm out, 600 ft AGL",
    mode: "final3", dep: "LOWI", arr: "LOWI", camera: "chase", weather: "clear",
    timePreset: "night", timeLocal: "2026-06-21T23:00:00+02:00",
    orbit: { yaw: 0.35, pitch: 0.1, dist: 88 }, frozen: true,
    teleport: { distNm: 2, altAglFt: 600, iasKt: 135 },
  },
  {
    id: "s6", file: "s6-overcast-4000ft.png",
    desc: "4,000 ft over the valley, overcast / rain preset",
    mode: "final3", dep: "LOWI", arr: "LOWI", camera: "chase", weather: "overcast",
    timePreset: "day", timeLocal: "2026-06-21T13:00:00+02:00",
    orbit: { yaw: 0.55, pitch: 0.04, dist: 96 }, frozen: true,
    teleport: { distNm: 5, altAglFt: 4000, iasKt: 150 },
  },
  {
    id: "s7", file: "s7-perf-overlay.png",
    desc: "s1 view with the performance overlay on",
    mode: "final3", dep: "LOWI", arr: "LOWI", camera: "chase", weather: "clear",
    timePreset: "dusk", timeLocal: "2026-06-21T18:10:00+02:00",
    orbit: { yaw: 0.5, pitch: 0.13, dist: 92 }, frozen: true, perfOverlay: true,
    teleport: { distNm: 3, altAglFt: 1093, iasKt: 138 }, perfSettleMs: 5000,
  },
];

const MIME = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8", ".png": "image/png",
  ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".svg": "image/svg+xml", ".webp": "image/webp",
  ".woff": "font/woff", ".woff2": "font/woff2", ".ttf": "font/ttf", ".wasm": "application/wasm",
  ".glb": "model/gltf-binary", ".gltf": "model/gltf+json", ".bin": "application/octet-stream",
  ".xml": "application/xml", ".txt": "text/plain; charset=utf-8", ".ico": "image/x-icon", ".map": "application/json",
};

function startStaticServer(webDir) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      try {
        const urlPath = decodeURIComponent(new URL(req.url, "http://127.0.0.1").pathname);
        const rel = urlPath === "/" ? "index.html" : urlPath.replace(/^\/+/, "");
        let file = path.resolve(webDir, rel);
        if (!file.startsWith(webDir + path.sep) && file !== webDir) { res.writeHead(403); res.end("Forbidden"); return; }
        if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(webDir, "index.html"); // SPA fallback
        const body = fs.readFileSync(file);
        res.writeHead(200, {
          "Content-Type": MIME[path.extname(file).toLowerCase()] || "application/octet-stream",
          "Content-Length": body.length,
          "Cache-Control": "no-store",
          "Access-Control-Allow-Origin": "*",
        });
        res.end(body);
      } catch (err) {
        res.writeHead(500); res.end(String(err.message || err));
      }
    });
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => resolve({ server, port: server.address().port }));
  });
}

function pngSize(file) {
  const buf = fs.readFileSync(file);
  if (buf.length < 24 || buf.toString("ascii", 1, 4) !== "PNG") return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), bytes: buf.length };
}

async function main() {
  if (!fs.existsSync(path.join(WEB_DIR, "index.html"))) {
    console.error(`[capture] built web app not found at ${WEB_DIR}. Run "npm run build" first.`);
    process.exit(1);
  }
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const scenes = SCENES.filter((s) => !ONLY.length || ONLY.includes(s.id));
  if (!scenes.length) { console.error(`[capture] no scenes match --only ${ONLY.join(",")}`); process.exit(1); }

  const { server, port } = await startStaticServer(WEB_DIR);
  const baseUrl = `http://127.0.0.1:${port}/index.html`;
  console.log(`[capture] serving ${path.relative(ROOT, WEB_DIR)} at ${baseUrl}`);
  console.log(`[capture] viewport ${VIEWPORT.width}x${VIEWPORT.height} CSS px @ DPR ${DEVICE_SCALE_FACTOR} = ${VIEWPORT.width * DEVICE_SCALE_FACTOR}x${VIEWPORT.height * DEVICE_SCALE_FACTOR} PNG`);

  const browser = await chromium.launch({
    headless: true,
    args: [
      "--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader",
      "--ignore-gpu-blocklist", "--enable-webgl", "--disable-dev-shm-usage",
    ],
  });
  let exitCode = 0;
  const report = {
    startedAt: new Date().toISOString(), baseUrl, viewport: VIEWPORT, deviceScaleFactor: DEVICE_SCALE_FACTOR,
    renderer: null, scenes: [], errors: [],
  };
  try {
    const context = await browser.newContext({
      viewport: VIEWPORT, deviceScaleFactor: DEVICE_SCALE_FACTOR, isMobile: true, hasTouch: true, userAgent: USER_AGENT,
      locale: "en-US", timezoneId: "Europe/Vienna",
    });
    const page = await context.newPage();
    page.on("pageerror", (err) => { report.errors.push(String(err.message || err)); console.error("[capture] pageerror:", err.message); });
    page.on("console", (msg) => {
      if (msg.type() === "error") {
        const t = msg.text();
        if (!/Failed to load resource|net::ERR|WebGL: INVALID|deprecated/i.test(t)) console.error("[capture] console.error:", t.slice(0, 300));
      }
    });
    await page.goto(baseUrl, { waitUntil: "domcontentloaded", timeout: 60000 });
    await page.waitForFunction(() => window.__RMFS_READY__ === true && !!window.__RMFS_CAPTURE__?.ready, null, { timeout: 180000 });
    report.renderer = await page.evaluate(() => {
      try {
        const c = document.querySelector("#cesium-container canvas");
        const gl = c && (c.getContext("webgl2") || c.getContext("webgl"));
        const ext = gl && gl.getExtension("WEBGL_debug_renderer_info");
        return gl ? (ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)) : null;
      } catch { return null; }
    });
    console.log(`[capture] app ready, WebGL renderer: ${report.renderer || "unknown"}`);

    for (const scene of scenes) {
      const t0 = Date.now();
      console.log(`[capture] ${scene.id}: ${scene.desc}`);
      const info = await page.evaluate((sc) => window.__RMFS_CAPTURE__.run(sc), scene);
      // Stream the tile set at a lower render scale (software CI renderers are frame-bound), then restore full quality.
      await page.evaluate(() => window.__RMFS_CAPTURE__.warmup(true));
      const tiles = await page.evaluate((o) => window.__RMFS_CAPTURE__.waitTilesStable(o), { quietMs: QUIET_MS, timeoutMs: Math.min(TILE_TIMEOUT_MS, 45000) });
      if (!tiles.ok) console.warn(`[capture] ${scene.id}: tile wait timed out after ${tiles.waitedMs} ms (active ${tiles.active}, cached ${tiles.cached})`);
      await page.evaluate(() => window.__RMFS_CAPTURE__.warmup(false));
      await page.waitForTimeout(1200);
      // Short settle at full resolution (normally already cached). Bounded so a software CI renderer cannot stall the job per scene.
      const tilesFinal = await page.evaluate((o) => window.__RMFS_CAPTURE__.waitTilesStable(o), { quietMs: 2500, timeoutMs: Math.min(TILE_TIMEOUT_MS, 60000) });
      if (scene.camera === "free") await page.evaluate((sc) => window.__RMFS_CAPTURE__.refineCamera(sc), scene);
      // Let the last uploaded textures reach the screen, and give the perf overlay time to fill its 1% low window.
      await page.waitForTimeout(scene.perfSettleMs || 1500);
      const outPath = path.join(OUT_DIR, scene.file);
      await page.screenshot({ path: outPath, type: "png", timeout: 120000 });
      const size = pngSize(outPath);
      const expectedW = VIEWPORT.width * DEVICE_SCALE_FACTOR, expectedH = VIEWPORT.height * DEVICE_SCALE_FACTOR;
      const sizeOk = !!size && size.width === expectedW && size.height === expectedH;
      let perf = null;
      if (scene.perfOverlay) {
        perf = await page.evaluate(() => window.__RMFS_CAPTURE__.perfStats());
        console.log(`[capture] ${scene.id} perf:`, JSON.stringify(perf));
      }
      report.scenes.push({ id: scene.id, file: scene.file, desc: scene.desc, width: size?.width, height: size?.height, bytes: size?.bytes, sizeOk, tiles, tilesFinal, info, perf, ms: Date.now() - t0 });
      console.log(`[capture] ${scene.id}: wrote ${path.relative(ROOT, outPath)} (${size?.width}x${size?.height}, ${(size?.bytes / 1024).toFixed(0)} KB) tiles cached ${tiles.cached} in ${Date.now() - t0} ms`);
      if (!sizeOk) { console.error(`[capture] ${scene.id}: unexpected PNG size ${size?.width}x${size?.height}, expected ${expectedW}x${expectedH}`); exitCode = 1; }
    }
  } catch (err) {
    console.error("[capture] failed:", err?.stack || err);
    report.errors.push(String(err?.message || err));
    exitCode = 1;
  } finally {
    try { await browser.close(); } catch { /* ignore */ }
    await new Promise((res) => server.close(res));
  }
  report.finishedAt = new Date().toISOString();
  if (STATS_PATH) {
    const p = path.resolve(ROOT, STATS_PATH);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, JSON.stringify(report, null, 2));
    console.log(`[capture] stats -> ${path.relative(ROOT, p)}`);
  }
  console.log(`[capture] done: ${report.scenes.length}/${scenes.length} scenes, exit ${exitCode}`);
  process.exit(exitCode);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
