# Pass 1 — builder notes

Builder: Buffy (Freebuff coding agent). Date: 2026-12-31.
Base: `443069b` on `main` (last code commit before this pass: `3c79025`).
Contract: `docs/REALISM-BAR.md`, plan: `docs/passes/pass-1.md`.

> **Device status.** No capture or number in this file was measured on a real
> iPhone 15 Pro or in the iOS Simulator. Every FPS / frame-time number below is
> from headless Chromium on a Linux CI/desktop-class CPU with SwiftShader
> (software WebGL 2), labelled **"not device"**. Real iPhone 15 Pro numbers are
> still required (bar rule P1 and the pass-2 gate).

---

## Item 0 — Evidence loop first (CI captures + perf overlay)

### What was added

- `scripts/capture-screens.mjs`: static server over the built web app
  (`ios/RMFS/Resources/Web`), headless Chromium at 852 x 393 CSS px, DPR 3,
  iPhone user agent, touch/mobile on -> 2556 x 1179 PNGs in `docs/screenshots/`.
  Scenes come from `docs/REALISM-BAR.md` section 6 (`s1` ... `s7`). For each
  scene the script:
  1. drives `window.__RMFS_CAPTURE__.run(scene)` (see `src/main.js`): sets
     quality `high`, a fixed aircraft and airport (LOWI), a fixed synthetic
     weather object (no NOAA / Overpass network dependency), a fixed local date
     and time, camera and orbit; launches the real flight controller; then
     holds the scene (`flight.frozen = true`: physics and input paused, camera,
     Cesium rendering, instruments and the perf overlay keep running);
  2. warms the tile stream at a lower render scale, restores full quality and
     waits until the tile set has been stable for 2 s (tile queue from
     `GlobeEngine.getTileStats()`, queue lengths + tile replacement cache);
  3. takes the PNG with `page.screenshot()` and checks it is 2556 x 1179.
  No screenshot is edited by hand.
- `.github/workflows/ios-ipa.yml`: new steps after `npm run build`:
  `npx playwright install chromium` -> capture -> upload artifact
  `realism-screenshots` -> commit the seven PNGs to `main` **only on
  `workflow_dispatch`** (no bot commit loop on push). Added
  `ios/build/capture.log` and `capture-stats.json` to the failure-log artifact.
  Job timeout raised to 60 minutes.
- Performance overlay (`Settings → Graphics quality → Performance overlay`,
  default **off**; stored as `perfOverlay` in `src/store.js`). In flight it
  shows FPS, 1% low, GPU ms, CPU ms, JS ms, memory, cached tiles, tile queue
  and render scale/quality. `#ft-fps` is hidden unless the overlay is on.
  - FPS: frames / elapsed over the last 0.25 s display window (sampled from
    rAF frame times, last 2400 frames kept).
  - 1% low: mean of the worst 1% frame times in that window, expressed as FPS.
  - JS ms: exponential average of time spent inside the flight `tick()`
    (physics, instruments, engine sync).
  - CPU ms: JS ms + Cesium render submit time (`scene.preRender` ->
    `scene.postRender`).
  - GPU ms: `EXT_disjoint_timer_query_webgl2` `TIME_ELAPSED_EXT` query around
    one Cesium frame (`GlobeEngine.enablePerfProbe()`), mean of the last 30
    completed queries; shows `n/a` where the extension is missing.
  - Memory: `performance.memory.usedJSHeapSize` where the engine exposes it
    (Chromium); `n/a` elsewhere.
  - Tiles: cached tiles in Cesium's tile replacement queue; CACHE = tiles
    still queued for load.

### Evidence run and numbers

- Actions run: _pending first dispatch_ (URL added after the run starts).
- Commit SHA: _pending_.
- Local dry run of the capture script (headless Chromium, SwiftShader, Linux
  container, 2 vCPU, **not device**): seven scenes written at 2556 x 1179.
  Numbers from `s7-perf-overlay.png` are listed in the item 8 section below
  once measured on the final code.
- Sun check: the capture hook reports Cesium's sun azimuth/elevation for the
  scene date; the unit test compares the NOAA solar equations against the NOAA
  Solar Calculator for LOWI 2026-06-21 18:10 CEST (azimuth 275.0 deg, apparent
  elevation 28.1 deg, tolerance 1 deg).

### What is still rough (item 0)

- CI capture runs on a software WebGL renderer (`SwiftShader`), so the FPS on
  `s7-perf-overlay.png` is a CI floor, not a device number.
- Earlier captures showed missing ground around LOWI while the tile set was
  still streaming; the warm-up + 2 s stable-tile wait fixes the framing, but
  on a slow runner the full high-zoom tile set can still be incomplete
  (tile stats are recorded per scene in `ios/build/capture-stats.json`).
- `docs/screenshots/` still holds the five older hand-made PNGs
  (`menu.png`, `planner.png`, ...). They are not evidence for this pass; the
  s1-s7 files are.
- GPU timer queries are not exposed in every WKWebView build; the overlay
  shows `n/a` there and pass 2 needs an Xcode GPU capture for the device
  budget.
