# Pass 1 — builder notes

Builder: Buffy (Freebuff coding agent). Date: 2026-12-31.
Base: `443069b` on `main` (last code commit before this pass: `3c79025`).
Contract: `docs/REALISM-BAR.md`, plan: `docs/passes/pass-1.md`.

> **Device status.** No capture or number in this file was measured on a real
> iPhone 15 Pro or in the iOS Simulator. Every FPS / frame-time number below is
> from headless Chromium with SwiftShader (software WebGL 2) on the macOS
> Actions runner (pixel checks and script design were also run locally on a
> Linux container, 2 vCPU), labelled **"not device"**. Real iPhone 15 Pro
> numbers are still required (bar rule P1 and the pass-2 gate).

## Pass status (2026-12-31)

This pass is **not complete**. Only items 0-2 have code; items 3-8 were not
started. Final Actions run for the code on `main`: run
https://github.com/Tyty97299/RMFS/actions/runs/53056393757 on `5ba6bd5`
(completed success: tests 18/18, web build, 7 evidence PNGs committed as
`e0e41f19`, Simulator boot, unsigned IPA and rolling release).

| Item | State | Done-when met? |
|---|---|---|
| 0 Evidence loop, perf overlay, notes | done | yes: run 53047960146 produced and committed the 7 PNGs (commit `b17c18d`) |
| 1 Real light (sun, shadows, ACES, haze, night) | partial | no: aircraft is CAST_ONLY (not ENABLED), no terrain shadows, night sky is black not dark blue, lights soft |
| 2 Raymarched clouds (no sprites) | partial | no: only the overcast "above deck" frame exists, no cumulus / level / below frames, 8 ms GPU budget unmeasured |
| 3 High-detail aircraft | not started | no |
| 4 3D cockpit | not started | no |
| 5 Runway / apron wear, water, terrain height | not started | no |
| 6 Quiet HUD | not started | no (the perf panel overlaps the camera bar in s7) |
| 7 Flight feel and touch | not started | no |
| 8 30 FPS on iPhone 15 Pro | not started | no device numbers exist |

Known defects left for the next pass: perf overlay overlaps the camera bar in
s7 (item 6); night light points still read as soft blobs (item 5 lighting);
`CloudPass` light-march samples use a single-octave noise at a different
scale than the extinction field; dead scaffolding left behind (`sync.yml`
transport workflow, cloud sprite canvas, unused `cloudMax` preset fields,
`inspect()`/debug flags in the capture hook); `sunLocalAngles(date, ...)`
ignores its `date` argument and reads the live uniform state.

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
  - FPS: frames / elapsed over the last 2400 rAF frame times kept (a ring
    buffer), refreshed on screen every 0.25 s.
  - 1% low: mean of the worst 1% frame times in that same 2400-frame buffer,
    expressed as FPS.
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

- Actions run: https://github.com/Tyty97299/RMFS/actions/runs/53047960146
  (workflow_dispatch, `main`, completed; tests, web build, evidence capture,
  simulator boot, unsigned IPA and rolling release all passed).
- Commit SHAs: `40bf60a` (item 0 code + notes), `4f9bb3b` (capture steps in
  `ios-ipa.yml`, `sync.yml`), `9bea082` (Playwright devDependency), `b17c18d`
  (the seven evidence PNGs committed by the workflow's own commit step).
- The first dispatch (`40bf60a`) failed at the capture step because
  `playwright` was not yet in `package.json`; fixed in `9bea082`.
- `s7-perf-overlay.png` from run 53047960146 (headless Chromium with
  SwiftShader on the macOS runner, **not device**): FPS 12, 1% low 10.0,
  GPU n/a, CPU 6.6 ms, JS 1.1 ms, memory 307 MB, tiles 320, cache 0,
  quality 100% HIGH. The CI capture step took about 23 minutes for the seven
  scenes because every scene consumed its full tile-wait budget on the
  software renderer (later bounded in the item 2 commit).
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

---

## Item 1 — Real light: sun and shadows, tone mapping, haze, night

### What was added

- `src/sim/Weather.js`: `solarPosition(date, latDeg, lonDeg)` — NOAA solar
  equations (Julian centuries, geometric mean longitude/anomaly, equation of
  centre, obliquity, right ascension/declination, equation of time, hour
  angle, apparent elevation with refraction, azimuth from north).
  `tests/weather.test.mjs` checks LOWI 2026-06-21 16:10Z against the NOAA
  values (azimuth 275.0 deg, apparent elevation 28.1 deg, +/- 1 deg).
- `src/render/GlobeEngine.js`:
  - **Sun:** the scene clock is the real UTC instant of the scene (Cesium
    `clock.currentTime`), so the sun azimuth/elevation in Cesium matches NOAA:
    the capture hook reports 275.0 deg / 28.1 deg for s1 and 328.1 deg /
    -12.9 deg for the 23:00 night scene. `_updateSunLight()` scales the sun
    light with real elevation (0.10 below -6 deg, 2.0 above +4 deg) and warms
    its colour near the horizon (white above 16 deg, amber at 0 deg). Without
    this Cesium keeps intensity 2 below the horizon and the terrain stays
    day-bright at night.
  - **Shadows:** `viewer.shadowMap` on, soft PCF, 2048 (high/ultra) or 1024
    (low/medium), range 1400 m, darkness 0.42, normal offset. The aircraft
    model casts (`ShadowMode.CAST_ONLY`); the globe (terrain) receives shadows.
    Airport buildings are disabled in the captures, so their shadow receiving
    is not shown in any evidence frame. Cast-only is a pass-1 workaround: the
    old ~3,300-triangle GLB has
    inconsistent vertex normals, so receiving its own shadow map darkened the
    whole airframe; item 3's rebuilt model restores receive.
  - **Tone mapping + bloom:** two Cesium `PostProcessStage`s after the scene:
    `rmfs_aces` (ACES filmic curve, exposure 0.92, saturation 1.04) and
    `rmfs_bloom` (threshold 0.84, strength 0.5, 16 taps over two rings).
    Enabled on `fx`
    presets (Medium and above), off on Low.
  - **Haze:** `scene.fog` density from visibility/rain, minimum brightness
    0.035 (night) / 0.06 (day), screen-space error factor 2.5; sky atmosphere
    hue/saturation/brightness shifts for night and heavy overcast.
  - **Night:** airport runway edge/threshold/approach/PAPI lights are rendered
    as a soft halo point plus a core point (halo 2.2-2.4x core), shown at
    night, in low visibility or when forced. Point sizes were reduced after
    the first capture showed 20 px blobs at 2 nm; the item 2 tuning commit
    reduced them again (cores PAPI 3.2, threshold 3, edge 2, approach 1.8 CSS
    px; halo 1.8-2.0x).
- `scripts/capture-screens.mjs`: `s5` is taken at 23:00 local (sun -12.9 deg,
  astronomical night) instead of 21:30 (sun -2.9 deg, civil twilight), so the
  "night approach" frame is actually night.

### What is still rough (item 1)

- Terrain does not cast shadows (`globe.shadows` stays `RECEIVE_ONLY`); long
  mountain shadows at dusk are therefore missing. Cost on SwiftShader was not
  acceptable for the 7-scene CI capture.
- The aircraft does not receive shadows (see above) and the old GLB still has
  no PBR materials; wing/gear contact shadow on the apron is a plain cast
  shadow, no ambient occlusion.
- Airport buildings from OpenStreetMap are plain extruded boxes and are
  disabled in captures (`osmBuildings=false`); they receive shadows but are
  not part of the evidence frames.
- Runway lights sit at airport elevation + 2 m / + 4 m; where rendered terrain
  is higher than the airport elevation the lights are hidden inside it. That
  terrain/elevation mismatch is item 5.
- The night frame has no stars, moon or light pollution dome; sky is black.
- All light tuning was checked on the SwiftShader capture renders and at 1x
  DPR debug renders only. Not verified on an iPhone 15 Pro or Simulator.

### Evidence (item 1)

- Commit: `ad92b36` (`feat(pass-1): item 1 — real sun, shadows, ACES tone
  mapping, haze, night look`).
- Actions run: https://github.com/Tyty97299/RMFS/actions/runs/53053322560
  (dispatched on the item 2 commit `51116fd`; no separate item-1-only run was
  dispatched). Evidence screenshots from that run: commit `c4d11ee`.
- What the run shows: `s5-night-approach.png` is now a dark night frame
  (black sky, dim moonlit airframe, runway/PAPI lights glowing); `s1` and
  `s7` show the ACES tone mapping without clipped white paint; the capture
  hook reports Cesium sun azimuth/elevation 275.0 / 28.1 deg for s1 and
  328.1 / -12.9 deg for s5.
- In the full-resolution night frame the runway/PAPI lights still read as
  soft coloured blobs at 2 nm (bloom plus halo on the point primitives);
  point sizes were reduced again in the item 2 tuning commit.

---

## Item 2 — Volumetric clouds (raymarched, no sprites)

### What was added

- `src/render/CloudPass.js` (new): a Cesium `PostProcessStage` (`rmfs_clouds`)
  added before the ACES stage. It raymarches two spherical shells around the
  earth centre: a low layer (cumulus with a rounded top for scattered /
  broken cover, a flat deck for overcast) and a flat high stratus layer
  (8,600-9,000 m). Density is a 3D value-noise field with a height profile
  and a cover threshold (`1 - cloudCoverPct`); each sample does a 2-tap light
  march toward the sun for self-shadowing and a forward-scatter term for the
  silver lining. Lit tops are near white, shaded bases pick up the blue-grey
  ambient term. The stage reads the scene depth (`czm_readDepth`, eye -> world
  through `czm_inverseProjection` / `czm_inverseView`) to stop at terrain,
  skips the work when the weather cover is below 15 %, renders at
  `textureScale` 0.5 (High/Ultra), 0.42 (Medium), 0.34 (Low) with 18 / 14 /
  10 steps, dissolves distant cloud into pale haze past 16 km and never
  falls back to sprite cards.
- `src/render/GlobeEngine.js`: `_initClouds()`, `_applyCloudWeather()` and a
  rewritten `setWeatherClouds()` (the billboard entities are gone; the
  `rmfs-clouds` data source stays only for touchdown smoke). Cloud base is
  airport elevation + METAR `cloudBaseFt` + 48 m geoid offset; overcast uses
  a thin deck (150-180 m) so s6 (4,000 ft AGL, base 3,200 ft) sits above the
  tops; broken cover uses 900-1,500 m thick cumulus. The shells use the WGS84
  radius under the camera (a mean earth radius shifted the deck by about
  3 km at 47 deg latitude).
- `scripts/capture-screens.mjs`: bounded tile waits after the first Actions
  evidence run showed the software renderer can spend the whole timeout on
  every scene (45 s warm-up, 60 s settle).
- Commits: `51116fd` (cloud pass, notes), `5ba6bd5` (tuning: cloud deck
  optics, smaller night light points, notes).
- Actions runs:
  - https://github.com/Tyty97299/RMFS/actions/runs/53053322560 on `51116fd`
    (capture step 18.8 min, 7 PNGs committed as `c4d11ee`);
  - https://github.com/Tyty97299/RMFS/actions/runs/53056393757 on `5ba6bd5`
    (final state of this pass; capture step 15.1 min, 7 PNGs committed as
    `e0e41f19`).
- What the final `s6-overcast-4000ft.png` (from `e0e41f19`) shows: the camera
  sits above a pale cloud sea; mountain ridges break through it; the deck has
  soft grey-blue shaded areas toward the camera and white tops toward the
  horizon; no billboard is visible in any of the seven frames.
- Follow-up tuning in `5ba6bd5`: the first full-resolution s6 frame (`c4d11ee`)
  showed a flat pure-white deck because the extinction coefficient saturated
  on the first ray sample. Extinction was lowered to 0.0019 (stratus) /
  0.0045 (cumulus), the ambient/sun terms rebalanced, and night light cores
  reduced again (PAPI 3.2, threshold 3, edge 2, approach 1.8 CSS px; halo
  1.8-2.0x).
- Final `s7-perf-overlay.png` (run 53056393757, SwiftShader on the macOS
  runner, **not device**): FPS 12, 1% low 10.0, GPU n/a, CPU 2.7 ms, JS
  0.8 ms, memory 326 MB, tiles 320, cache 0, quality 100% HIGH. The FPS chip
  in the same frame reads 13 FPS (a different averaging window from the
  overlay's 2400-frame buffer).

### What is still rough (item 2)

- Verified locally at 1x DPR on s6 (overcast): the frame shows a pale cloud
  sea below the camera, mountain ridges breaking through and a high stratus
  veil; no billboard is present. The deck reads flat (little top-side relief
  and no shadow on the cloud tops) because the 150 m thick overcast has a
  soft top profile and a 1-octave light march.
- Cumulus (broken cover) was not captured: the only capture weather with
  cloud is `overcast`; there is no "level with" or "below the deck" frame in
  s1-s7. This does not meet the item 2 done-when (above / level / below).
- 8 ms GPU budget is not measured: no GPU timer numbers on a device; on
  SwiftShader (not device) the pass is far above 8 ms and only the s6 frame
  uses it.
- Rendering at half resolution shows softer cloud edges than terrain; there
  is no depth-aware upsample.
