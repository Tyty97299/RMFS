# Pass 2 — Finish the light and clouds, then the real aircraft, cockpit and feel

Status: ready for the builder
Base: `main` at commit `3da04d4` (last code commit `5ba6bd5`, last docs commit `3da04d4`).
Target device: iPhone 15 Pro. Build: GitHub Actions. No IPA delivery.
Contract: `docs/REALISM-BAR.md` v2.0.

Read first:
- `docs/REALISM-BAR.md` (rules and automatic-fail list)
- `docs/SOURCES.md` (free sources and licences only)
- `docs/ARCHITECTURE.md`
- `docs/reviews/pass-1-builder-notes.md` (what pass 1 did and what it admitted is rough)
- `docs/passes/pass-1.md` (item definitions still in force)

---

## 0. Orchestrator review of pass 1 (honest, from the repo and the 7 PNGs)

I read main (`3da04d4`), the pass-1 commits and the seven PNGs that CI committed
in `e0e41f1` / `e0e41f19`. I did not judge from the builder's report.

**Realism score for this build: 3.5 / 10** (up from 3.0 at `b57a90f`).
It is still a working simulator with real Earth data and a clean evidence
loop. It does not look like MSFS 2024. Do not call it "MSFS-like" anywhere in
the repo or release notes yet.

Plain truth, frame by frame:

- **s1 (golden hour, chase):** Ground imagery and mountains are real and read
  well. The aircraft is a smooth white tube with a stretched, blurry "Air
  France" livery, no panel lines, no glass, crude gear, and no shadow under
  it. The two flat PFD/ND cards, the throttle column and the flight pad cover
  about half the frame. The sky is a flat pale gradient with no cloud and no
  warm low-sun glow. This is the strongest phone-game signal in the pass.
- **s2 (apron chase):** Frame is dominated by the untextured fuselage and
  flat green grass. The livery lettering is smeared. Gear and wheel chocks
  read as toy parts. No cast shadow grounding the aircraft on the apron
  (the aircraft is `CAST_ONLY`, and the apron shot shows no contact shadow).
  The PFD/ND cards still float over the world.
- **s3 (cockpit cruise):** There is no cockpit. It is a nose camera with the
  same two flat 2D canvas panels over the left side, a flat cyan sky, and no
  glareshield, frame, pedestal or windshield. Automatic-fail item 7 of the bar
  is present. The valley imagery is good.
- **s4 (runway closeup, 2 m):** The worst frame. The runway is a blurred dark
  slab with smeared white markings, no asphalt grain, no rubber, no worn
  paint, no grass edge, and the markings are unreadable. It fails T3 and L7
  outright. The PFD/ND panels sit over it.
- **s5 (night approach):** Sky is near black (no dark blue, no stars, no
  horizon glow). The ground is almost black with no town light clusters. The
  runway/PAPI lights are large fuzzy green/white blobs floating to the right
  of the aircraft, not small points at true spacing. Fails L1, T8 and the
  "crushed black night" toy-list item. The airframe is lit by a flat moonlight
  with no shadow.
- **s6 (overcast 4,000 ft):** No billboard sprite is visible (that part of
  item 2 is real). But the cloud deck is a smooth, uniform white sheet with
  almost no relief, no sunlit top vs blue-grey base, no structure, and a hard
  flat edge at the mountain line. It reads as fog, not a cloud layer. Fails L6
  on look. No cumulus, no level frame, no below-deck frame exist.
- **s7 (perf overlay):** The overlay panel overlaps the camera bar and top
  pills, so U4 fails. It reads 12 FPS, 1% low 10.0, GPU `n/a`, CPU 2.7 ms,
  JS 0.8 ms, memory 326 MB. That is headless Chromium with SwiftShader
  (software rendering) on the runner, **not an iPhone 15 Pro**, and it is not
  a frame rate claim. There is no device number in the repo.

What pass 1 did finish correctly:

- Item 0 evidence loop: capture script, 7 PNGs written by CI, perf overlay
  behind a setting, PNG size check 2556 x 1179, notes file. Good.
- Sun position test (NOAA within 1 deg), ACES + bloom stages wired, fog and
  night light controls exist in code, sprite cloud billboards are gone.

### Pass-1 item status (against the done-when in `docs/passes/pass-1.md`)

| Item | Status | Why |
|---|---|---|
| 0 Evidence loop, perf overlay, notes | **done** | CI produces and commits s1-s7; overlay exists, off by default; notes written |
| 1 Real light: sun, shadows, ACES, haze, night | **part done** | Sun position + test, ACES, bloom, haze, night light in. Missing: aircraft receive shadows (`ShadowMode.CAST_ONLY` at `GlobeEngine.js:684`), terrain cast shadows (`globe.shadows` stays `RECEIVE_ONLY`), night sky is black not dark blue, runway/PAPI lights still blobs, no star field |
| 2 Volumetric clouds | **part done** | Raymarched `CloudPass.js` installed, no sprites. Missing: cumulus frame, level frame, below-deck frame, deck relief and self-shadow look, 8 ms GPU number, depth-aware upsample |
| 3 High-detail aircraft exterior | **not started** | Still ~3,300-tri procedural tube in `ModelBuilder.js` |
| 4 3D cockpit + anchored instruments | **not started** | Cockpit view is nose camera + flat `.inst-panel` cards (`index.html:58-60`) |
| 5 Runway, apron, water detail | **not started** | s4 is a blurred slab; no PBR wear; water unchanged |
| 6 Quiet in-flight HUD | **not started** | Panels cover the view in every frame; overlay overlaps camera bar in s7 |
| 7 Flight feel and touch | **not started** | No new number/inertia tests beyond the 18 existing |
| 8 30 FPS on iPhone 15 Pro | **not started** | No device number; CI is software WebGL only |

Also missing from pass 1 and required by the bar: `docs/CREDITS.md` does not
exist yet (toy-list item 10). Create it in item 3 and keep it current.

---

## Working rules for this pass

- Do the items in the order below. Commit after each item.
- Every pass ends with a green Actions run (tests, web build, evidence
  capture, Simulator boot, unsigned IPA, rolling release) and
  `docs/reviews/pass-2-builder-notes.md` with the run URL, commit SHA,
  measured numbers and an honest rough list. Mark every number "device" or
  "not device".
- Never call the sim "MSFS-like" while the bar is not met.
- Only free assets, free data and free tools. Nothing paid (see `SOURCES.md`).
- Push with plain git. Do not build payload tarballs on tmpfiles.org with
  sha256 checks; the sync workflow failed that way twice and was removed
  (`02df629`). Do not re-add it.
- `scripts/capture-screens.mjs` imports `playwright`, so `playwright` must
  stay in `package.json` (`devDependencies`, already there) and
  `npx playwright install chromium` must stay in the workflow before the
  capture step.
- No hand-edited evidence PNGs. Every proof frame comes from the capture job.

---

## Capture script changes needed for this pass

All new proof frames go through `scripts/capture-screens.mjs` and the capture
hook `window.__RMFS_CAPTURE__` / `window.__RMFS_READY__` in `src/main.js`.
Keep s1-s7 names and scenes exactly as the bar's section 6 table defines.

1. `SCENES` array in `scripts/capture-screens.mjs`: keep s1-s7; add extra
   scenes with ids `e1` ... `e12` and `file` paths under
   `docs/reviews/evidence/pass-2/` (the script already takes `--out`, or
   allow a per-scene `outDir`). Suggested extra scenes:
   - `e1-golden-hour-close.png` — LOWI apron, 3/4 close at 5 m, 18:10 local
   - `e2-apron-0900.png` — LOWI apron, 09:00 local, shadow on apron
   - `e3-cumulus-above.png` — broken cover, 1,500 ft above the tops
   - `e4-clouds-level.png` — broken cover, level with the cumulus tops
   - `e5-clouds-below.png` — broken cover, 500 ft below the base
   - `e6-cockpit-forward.png` — A330 cockpit forward, 2,000 ft AGL, 13:00
   - `e7-cockpit-left.png`, `e8-cockpit-down.png` — same, looking left and down
   - `e9-cockpit-night.png` — A330 cockpit, 23:00 local
   - `e10-runway-2m.png` — same as s4, kept for comparison
   - `e11-weather-states.png` — rain + storm presets side by side (two files
     `e11-rain.png`, `e12-storm.png`)
   - `e13-hangar.png` — hangar preview with the new model
2. `CAPTURE_WEATHER` in `src/main.js`: add a `broken` (cumulus) preset with
   base ~1,200 m AGL, 55 % cover, and a `storm` preset with rain and low
   visibility, so the cloud and weather captures have a weather object that
   comes from the same code path as METAR.
3. `src/main.js` `installCaptureHook().run(scene)`: add optional
   `scene.orbit`, `scene.cockpitLook` (`{yaw,pitch}` for left/down views),
   `scene.weather`, `scene.perfOverlay`, `scene.quality`. Remove the dead
   `inspect()` debug fields and unused flags once they are no longer needed
   (builder notes listed them as defects).
4. `scripts/capture-screens.mjs`: remove the hard-coded
   `--use-angle=swiftshader` args only if the runner actually has a hardware
   GPU; record the renderer string in `capture-stats.json` in every case. The
   renderer string must appear in the builder notes next to any FPS number.
5. Add a `--fly-seconds <n>` option to the capture script for the perf probe:
   after the frame is settled, let the scene run live (unfrozen) for n seconds
   while sampling `perfStats()` every 250 ms, and write mean FPS, 1% low,
   CPU ms, JS ms, GPU ms and memory to the stats JSON. This gives a stable
   in-CI measurement (still "not device").

---

## Priority 1 — Finish pass-1 item 1: light, shadows, night (L1-L5, L8-night, A6)

Status: part done.

Files and functions:
- `src/render/GlobeEngine.js` `init()` (shadow map setup around lines 218-225):
  keep soft shadows. Set `this.viewer.scene.globe.shadows =
  Cesium.ShadowMode.CAST_ONLY` on High/Ultra only (terrain casts, still
  receives). `viewer.shadowMap.maximumDistance` 1400 -> 2000 m for valley
  ridges at LOWI. Do not enable terrain casting on Low/Medium if it costs
  more than 2 ms (measure it).
- `src/render/GlobeEngine.js` `_swapModel()` (line 656, the model entity
  around line 684): change `shadows: Cesium.ShadowMode.CAST_ONLY` to
  `ENABLED` once the item 3 model with correct normals is in. If the old GLB
  is still in place, fix the normals in `ModelBuilder.buildAircraftGLB()` so
  `ENABLED` does not darken the airframe. This is required, not optional:
  rule A6.
- `src/render/GlobeEngine.js` `_applyWeatherLook()` / `_updateSunLight()`:
  night sky colour. Cesium's sky atmosphere goes dark grey; add a night-sky
  pass or a skybox with a dark blue gradient (zenith ~ `#050b18`, horizon
  ~ `#0b1a33`), a star field (free CC0 star catalogue or procedural points,
  dim and sparse, no neon), and a small moon disc when the moon is up.
  A `PostProcessStage` that tints only pixels where `depth >= 0.9999` (keep
  the existing ACES order: clouds -> sky/night -> ACES -> bloom) is the
  cheapest path. Also raise the fog minimum brightness for night so the
  horizon is dark blue, not black.
- `src/render/GlobeEngine.js` `_refreshLights()` and
  `src/render/airportOverlay.js` `buildRunwayLights(airport)`: runway, PAPI,
  threshold, approach and city lights. Shrink points to true angular size
  (PAPI core <= 2.2 CSS px at 2 nm, halo <= 1.5x, additive, no large bloom
  spill), place PAPI on the left of RWY 08 at 300 m past threshold, 2 red +
  2 white on the 3 degree path, and tie city lights to OSM building/road
  clusters instead of random blobs. Lights must sit above rendered terrain
  (`renderedGroundHeightM`), not at airport elevation + fixed offset.
- `src/render/GlobeEngine.js` `sunLocalAngles(date, latDeg, lonDeg)`: make it
  actually use the `date` argument (it currently reads live uniform state),
  and keep the NOAA test in `tests/weather.test.mjs` green.

Must look like:
- Golden hour: long soft shadows from ridge, buildings and aircraft fall in
  the correct direction (sun az 275 deg at LOWI 18:10), warm low-sun glow on
  the horizon, blue-grey distant ridges.
- Night: dark blue sky with faint stars, warm/cool town light clusters along
  roads, crisp small runway and PAPI lights (2 red + 2 white), no black
  holes, no giant blobs, aircraft lit by dim moonlight with a shadow.
- Noon: aircraft receives its own shadow (no dark whole-airframe bug), no
  shadow acne on the runway, no floating shadow.

Acceptance test (measurable):
- Unit test: `sunLocalAngles` returns the same az/el for two different dates
  when passed those dates (proves `date` is used), plus the existing NOAA
  test.
- Pixel check in capture stats (add to `capture-screens.mjs`): sample s5
  sky above horizon -> mean blue channel > red channel and mean luminance
  in 0.02-0.12 (dark blue, not black); s1 runway white patch max luminance
  < 0.98 (no clip); s2 apron under the aircraft darker than apron 20 m away
  by at least 15 % (contact shadow present).
- `e1`, `e2`, `e9` show shadows, dark-blue night sky, small lights.

CI proof captures: `s1-lowi-golden-hour.png`, `s2-lowi-apron-chase.png`,
`s5-night-approach.png`, plus `e1`, `e2`, `e9` and the pixel-check numbers
in `capture-stats.json` copied into the builder notes.

---

## Priority 2 — Finish pass-1 item 2: clouds that look volumetric (L6)

Status: part done. No sprites (good). Deck is smooth and flat (bad). No
cumulus, level or below frames exist. No GPU number.

Files and functions:
- `src/render/CloudPass.js`: `CLOUD_FS` shader and `setLayers()` /
  `setQuality()`.
  - Fix the light march: use the same multi-octave density function and
    scale as the extinction field (the current 1-octave light sample at a
    different scale is why tops have no shadow). Add at least 3-4 octaves
    for the main field on High, 2 on Medium.
  - Overcast deck: give it top-side relief (billows of 150-400 m) and a
    thicker top profile so the top is lit and the base is blue-grey; add a
    height-dependent sun gradient across the top.
  - Cumulus layer: rounded towers with clear gaps, base from METAR cloud
    base, cover from weather cover percent, shaded blue-grey bases, bright
    white tops, forward-scatter silver lining toward the sun.
  - Depth-aware upsample: bilateral or 4-tap depth-weighted upsample of the
    half-res cloud buffer onto the full-res color so cloud edges are as
    sharp as terrain (or render at 0.75 scale on High if the budget allows).
  - Keep the no-sprite rule; `makeSprites()` and the old cloud sprite canvas
    in `GlobeEngine.js` (line ~70) are dead code and must be deleted.
- `src/render/GlobeEngine.js` `_applyCloudWeather()` / `setWeatherClouds()` /
  `_initClouds()`: drive cumulus cover from METAR / preset (`CAVOK` = 0 %,
  `FEW` ~ 20 %, `SCT` ~ 40 %, `BKN` ~ 65 %, `OVC` ~ 100 %), add a high
  stratus layer only when the weather says high cloud, and make rain/storm
  add a low dark deck.
- `src/main.js` `CAPTURE_WEATHER`: add the `broken` and `storm` presets
  (see capture changes above).

Must look like:
- Above the cumulus: separate puffy towers with lit tops, shadowed sides
  and visible gaps to the ground.
- Level with the deck: cloud tops and bases with depth, sunlit rims, blue-grey
  undersides, no repeating pattern.
- Below the deck: dark grey bases overhead, shafts of lighter sky between
  cells, horizon clear.
- Overcast: a textured deck with slow billows and light variation, not a
  flat white sheet.

Acceptance test (measurable):
- Add a GPU-time probe to the stats JSON: set the existing
  `EXT_disjoint_timer_query_webgl2` probe around the cloud stage (or measure
  the scene with cloud stage on vs off over the same frozen camera) and
  report mean cloud ms per frame. On CI SwiftShader this only proves it is
  measured; the 8 ms High budget is checked on device / hardware GPU and
  marked "not device" until then. If no GPU timer is available, report
  `n/a` and say so.
- Pixel check: in `e3`, sky above the deck has cloud pixels with luminance
  spread (p95 - p5 > 0.15) and shaded base pixels (blue > red by > 0.05) —
  proves relief and blue-grey bases. In `e5`, top half of frame is darker
  than horizon by at least 20 %.
- No sprite check stays: grep `makeSprites` returns nothing.

CI proof captures: `s6-overcast-4000ft.png`, `e3-cumulus-above.png`,
`e4-clouds-level.png`, `e5-clouds-below.png`, plus cloud ms in
`capture-stats.json` and the builder notes.

---

## Priority 3 — Item 3: high-detail aircraft exterior (A1-A3, A5, A6)

Status: not started. This is the biggest toy signal after the HUD.

Files and functions:
- `src/render/ModelBuilder.js`: `buildAircraftGeometry()`,
  `buildAircraftGLB()`, `addFuselage()`, `addLiftingSurface()`,
  `addNacelle()`, `addWinglet()`, `addVerticalFin()`, `addFlapPanel()`,
  `getLiveryCanvases()`. Either replace with a free CC0/CC-BY 4.0 airliner
  glTF loaded from `assets/models/`, or rebuild procedurally to the same bar.
- `scripts/build-fleet.mjs` and `src/data/aircraft.json` if the model path
  changes; keep 20 variants and 94 liveries working.
- `src/render/HangarPreview.js`: use the same high-detail model.
- `src/render/GlobeEngine.js` `_swapModel()`: `shadows: ENABLED` and a
  contact shadow (grounded dark patch or shadow-catcher plane) under the
  wheels on the apron.
- New `assets/models/` (free licences only) and new `docs/CREDITS.md`
  listing every source with author, link and licence.

Must look like:
- At 5 m: smooth nose and tail cone, wing-body fairing, flap track fairings,
  engine nacelles with inlet lip, dark intake with modelled fan face and
  spinner, exhaust cone, detailed gear with struts, bogies, tyres and gear
  doors, window recesses or real glass.
- PBR paint with normal/roughness/metalness: glossy white paint, metallic
  leading edge, matte rubber, glass that reflects the sky, subtle panel
  lines and rivets.
- Liveries sharp on the real panel layout, not stretched or mirrored.
- Ailerons, elevators, rudder, flaps, spoilers, gear and doors move with
  controls and phase; nav/beacon/strobe/landing lights show at the right
  time with a small glow.
- At least 40,000 triangles on the hero aircraft at the closest view.

Acceptance test (measurable):
- `npm test` adds a fleet model test: every aircraft's GLB reports at least
  40,000 triangles for the hero A330-300 and 737-800, every material has
  baseColor/normal/roughness/metalness textures, and the GLB size is sane.
- `capture-stats.json` records model triangle count per scene (`inspect()`
  can expose renderer info; remove debug-only fields after).
- Capture pixel check: no faceted edge is subjective, so the 5 m captures
  are the proof. Also verify `A330-300` dimensions in the model metadata:
  length 63.66 m, span 60.30 m, height 16.83 m; 737-800 length 39.47 m,
  span 35.79 m (T3).
- `docs/CREDITS.md` exists with a licence line per asset.

CI proof captures: `s1`, `s2`, `s3` (aircraft visible), `e1-golden-hour-close.png`,
`e13-hangar.png`, and a night light frame (`e9` or a new `e14`).

---

## Priority 4 — Item 4: 3D cockpit with anchored live instruments (C1-C4, C6)

Status: not started. Automatic-fail item 7 is present right now.

Files and functions:
- New `src/render/Cockpit.js`: build or load the A330 and 737 cockpit (free
  CC-BY model or procedural geometry) with glareshield, windshield frame and
  pillars, side windows, overhead panel block, centre pedestal with thrust
  levers, flap and speedbrake levers, sidestick or yoke, seats, panel
  textures and labels/screws.
- `src/render/GlobeEngine.js` `setCameraMode()` / `updateCamera()` /
  `_setFov()` and the cockpit branch around line 875: pilot eye 1.1-1.3 m
  above the seat, horizontal FOV 65 +/- 5 deg, horizon near mid-screen,
  never clip through frame geometry in turbulence. Cockpit view default for
  a flight start.
- `src/render/Instruments.js`: render PFD, ND, ECAM canvases at device pixel
  ratio and map them onto emissive 3D display surfaces inside the cockpit
  (left PFD, ND beside/under it, ECAM centre-lower or right, per type).
- `src/ui/flight.js` `setCamera()` / `_updateHud()` and `index.html` lines
  56-60: hide the floating `.inst-panel` PFD/ND/ECAM in cockpit view (they
  now live in the cockpit). Remove them from chase view unless the user opens
  "Instruments".
- Add sunlight through the windshield, soft glareshield shadow and a small
  sky reflection on the glass; night panel/display glow that stays readable.

Must look like:
- Forward view: windshield frame and pillars, glareshield, overhead block
  edge, pedestal with thrust levers, live PFD/ND readable and sitting in the
  panel, sky and valley through the glass.
- Left and down views: side window and panel/seat, no missing walls or holes.
- Night: dim glowing displays and panels, never crushed black.

Acceptance test (measurable):
- DOM/capture check: in cockpit view `.inst-panel` overlays are not visible
  (`getComputedStyle(...).display === "none"` or removed); add this check to
  `capture-screens.mjs` for the cockpit scenes and fail the capture if a
  floating panel is visible.
- Camera check: capture hook reports camera height above seat 1.1-1.3 m, FOV
  60-70 deg, horizon within 10 % of mid-screen.
- Instrument values read from the PFD/ND at the scripted state match the
  telemetry (speed, altitude, heading) within display rounding; add a unit
  test on `Instruments.js` formatting if it is testable in Node.

CI proof captures: `s3-cockpit-cruise.png`, `e6-cockpit-forward.png`,
`e7-cockpit-left.png`, `e8-cockpit-down.png`, `e9-cockpit-night.png`.

---

## Priority 5 — Item 5: runway, apron and water detail (T3, T7, L7)

Status: not started. `s4` currently fails T3 and L7.

Files and functions:
- `src/render/airportOverlay.js`: `buildAirportOverlay(airport)` runway
  material and geometry, `buildRunwayLights(airport)` PAPI placement and
  scale.
- `src/render/GlobeEngine.js`: `loadAirport()`, imagery zoom over the
  airport, runway overlay material setup; water appearance (Inn river).
- `src/sim/Scenario.js`: true-scale runway and PAPI geometry.
- `src/render/GlobeEngine.js` `_applyWeatherLook()`: wet runway roughness
  when rain (needed for L8 rain from pass 2).

Must look like:
- At 2 m above RWY 08: crisp 2,000 m x 45 m runway, designators ~6 m x 18 m
  readable, 0.9 m centreline, touchdown-zone bars, aiming points, edge lines,
  asphalt grain normal map, rubber deposits in the touchdown zones, worn
  paint, irregular grass edge. No blur, no clean grey slab.
- PAPI left of RWY 08, 300 m past threshold, 2 red + 2 white on a 3 degree
  path.
- Inn river with angle-dependent sky colour (Fresnel), low-sun glitter, soft
  shoreline blend — not a flat blue sheet.

Acceptance test (measurable):
- Unit test in `tests/` or a geometry check: runway overlay geometry matches
  2,000 x 45 m and heading 081/261 within 0.5 deg; PAPI at 300 m +/- 5 m
  past threshold, left of centreline.
- Pixel check on s4/e10: edge contrast of the centreline/designator region
  above a threshold (markings must be crisp, not smeared) — record the
  measurement in stats.
- `e10-runway-2m.png` and `s4-runway-closeup.png` hold at full 2556 x 1179.
- `e11-rain.png` / `e12-storm.png` (Priority 7 weather) show wet sheen and
  rain streaks.

CI proof captures: `s4-runway-closeup.png`, `s2-lowi-apron-chase.png`,
`e10-runway-2m.png`, plus a river frame (`e15-river.png`).

---

## Priority 6 — Item 6: quiet in-flight HUD (U1, U2, U4)

Status: not started.

Files and functions:
- `index.html` (HUD markup lines 30-120), `src/styles/flight.css`,
  `src/styles/flight-responsive.css`, `src/ui/flight.js`
  (`_updateHud()`, settings/overlay wiring, `_renderPerfOverlay()`).
- `src/main.js` settings UI for overlay toggle.

Must look like:
- Default flight view shows only small translucent top pills (route /
  aircraft, pause, camera, settings), a small weather message line when
  needed, and compact touch controls. No large PFD/ND cards over the globe.
  No FPS chip in normal play. Camera bar and systems row collapsed by default
  or small. Liquid-glass styling on iOS 26 where it fits.
- Perf overlay panel sits so it never overlaps the camera bar or top pills
  (fix the s7 overlap), and shows the extra numbers from item 8.
- No clipped or overlapping text at 2556 x 1179 landscape and portrait; no
  emoji, no thick neon outlines.

Acceptance test (measurable):
- Capture check in `capture-screens.mjs`: compute the bounding boxes of the
  overlay panel (`#perf-overlay`), camera bar (`#camera-bar`) and top pills in
  the s7/e-perf frame and fail the capture on any intersection. Also assert
  `.inst-panel` is hidden in cockpit and chase views by default.
- Screenshot s1 after this item shows the aircraft and valley unobstructed
  except for the small pills and compact controls.

CI proof captures: `s1-lowi-golden-hour.png`, `s3-cockpit-cruise.png`,
`s7-perf-overlay.png`, plus portrait `e16-portrait.png` at 393 x 852 CSS px
(1179 x 2556 PNG).

---

## Priority 7 — Item 7: flight feel and touch controls (F1-F5)

Status: not started.

Files and functions:
- `src/sim/FlightPhysics.js`: inertia, lift/drag, thrust, flap/gear, ground
  effect, stall, crosswind handling, nose-wheel steering, brakes/autobrake,
  touchdown/bounce/rollout.
- `src/sim/Autopilot.js`: mode capture/hold without hunting or overshoot.
- `src/ui/flight.js`: yoke/stick drag response curve, throttle fine control
  near idle, rudder slider, ensure globe camera touch never moves controls.
- `tests/physics.test.mjs`: new tests.

Must feel like:
- A330-300 rotates about 150 kt, cruises near M 0.82; 737-800 rotates about
  145 kt, cruises near M 0.78; approach speeds follow flap setting.
- Full roll input takes about 2 s to reach 30 deg bank, not a snap. Heavy,
  not arcade.
- Ground roll, crosswind, bounce and rollout stay on the centreline.

Acceptance test (measurable):
- New tests in `tests/physics.test.mjs`: takeoff rotation, climb, cruise and
  landing within 5 % of the type numbers; 30 s telemetry test that fails on
  arcade roll response (30 deg bank not reached before 1.5 s, reached by
  3 s); autopilot capture/hold within tolerance; autoland rollout stays
  within 3 m of centreline.
- Touch: script a drag sequence in a unit-testable helper (or in the capture
  hook) and record response values; write the touch steps and values in the
  builder notes.
- `npm test` green with the new tests (count rises above 18).

CI proof capture: `s1` / `e1` for the visual state and the test output in the
builder notes; add a header/summary frame if helpful (`e17-hud.png`).

---

## Priority 8 — Item 8: performance and the true iPhone 15 Pro FPS question (P1-P5)

Status: not started. The only FPS number in the repo (12 FPS on s7) is
headless Chromium with SwiftShader (software WebGL) on a CI runner. It is
**not** an iPhone 15 Pro number and must never be reported as one.

Files and functions:
- `src/render/GlobeEngine.js`: `RESOLUTION_QUALITIES` (`resScale`, `fx`,
  `shadowSize`, cloud presets), `setResolutionQuality()`, `enablePerfProbe()`
  / `_pollGpuQueries()` / `getPerfStats()`, Auto quality step-down (frame
  time > 33 ms for 3 s steps quality down; recover only with hysteresis).
- `src/ui/flight.js`: perf overlay content and the device benchmark mode.
- `src/main.js`: Settings toggle for overlay and benchmark export.
- Tile cache: `GlobeEngine.js` tile cache bound (2 GB max with eviction),
  async streaming, Airplane-mode low-res fallback (`getTileStats`,
  `renderedGroundHeightM`).

Must do:
- Presets Low / Medium / High / Auto. High targets 30 FPS+ on iPhone 15 Pro
  at 0.75 render scale; Medium must always hold 30 FPS; Auto steps down over
  33 ms for 3 s.
- Budgets in the overlay: terrain/imagery, clouds, aircraft/cockpit, post
  fx, total GPU, CPU, JS, memory, tiles.
- Bounded tile cache and Airplane-mode fallback.
- **How we get a real frame-rate claim without a device:** we cannot, from
  cloud CI alone. So do both:
  1. Add a **device benchmark mode** in the app: Settings -> "Run device
     benchmark" (and URL `?bench=1`), which runs a fixed 60 s scripted flight
     (the s1 view plus a cloud transit) and shows a result card with mean FPS,
     1% low, CPU ms, JS ms, GPU ms (if the WebGL timer extension exists in
     WKWebView, else `n/a`), memory and quality preset, plus a "Copy results"
     JSON button. It must be reachable without a debug menu and must record
     the device model and iOS version.
  2. Until Tylian runs that benchmark on his own iPhone 15 Pro, mark P1/P2
     in `docs/reviews/pass-2-builder-notes.md` as **UNPROVEN (not device)**.
     State plainly: "The 30 FPS goal is not proven. CI numbers are software
     rendering only." Do not write any device-style claim anywhere.
  3. In CI, keep the SwiftShader number only as an index for regressions
     (same runner, same settings, compare run to run), and add the CPU/JS/GPU
     timings and memory from `perfStats()` to `capture-stats.json`.

Acceptance test (measurable):
- `capture-screens.mjs --fly-seconds 60` writes a perf block to
  `capture-stats.json` with mean FPS, 1% low, CPU ms, JS ms, GPU ms, memory
  and renderer string; the builder notes repeat those exact numbers with
  "not device" and the renderer string.
- Device benchmark mode exists, is documented with steps, and its JSON
  schema is fixed so Tylian can paste the result back.
- s7 overlay geometry check passes (no overlap).
- `s7-perf-overlay.png` must not be described as a 30 FPS proof until a
  device result is attached.

CI proof capture: `s7-perf-overlay.png` plus `capture-stats.json` perf block.
Device result: separate, required from Tylian's iPhone 15 Pro before P1/P2
can be marked passed.

---

## Constraints for this pass (read twice)

1. **Push normally with git.** Do not build payload tarballs on tmpfiles.org
   with sha256 checks. The sync workflow failed that way twice and was
   removed in `02df629`. Do not re-add it.
2. **Playwright first.** `scripts/capture-screens.mjs` imports `playwright`.
   `playwright` must be in `package.json` before any capture step runs, and
   `npx playwright install chromium` must run before the capture step in
   `.github/workflows/ios-ipa.yml`.
3. **Free only.** The repo is public and MIT. Use only free assets, free data
   and free tools (CC0 / CC-BY 4.0; see `SOURCES.md`). Nothing paid. Record
   every source in `docs/CREDITS.md`.
4. **Green pass, every pass.** Every pass ends with a green CI run (tests,
   capture, iOS Simulator boot, unsigned IPA, rolling release) and
   `docs/reviews/pass-2-builder-notes.md` with the run URL, commit SHA,
   measured numbers labelled device / not device, and an honest rough list.
5. **No IPA delivery, no "MSFS-like" claim** while the bar is not met.

---

## Definition of done for pass 2

- [ ] Item 1 finished: aircraft receives shadows, terrain casts on High,
      dark blue night sky with stars, small runway/PAPI lights, `sunLocalAngles`
      uses its date argument.
- [ ] Item 2 finished: cumulus, level and below-deck frames exist; deck has
      relief and blue-grey bases; cloud GPU ms measured or marked `n/a`;
      sprite code deleted.
- [ ] Item 3: hero aircraft >= 40,000 triangles, PBR textures, moving parts,
      lights, receive + contact shadows, `docs/CREDITS.md` written.
- [ ] Item 4: 3D cockpit with live anchored PFD/ND/ECAM; no floating panels
      in cockpit view; left/down/night cockpit frames exist.
- [ ] Item 5: s4 runway close-up sharp with wear and true scale; PAPI correct;
      river Fresnel/glitter.
- [ ] Item 6: quiet HUD; overlay does not overlap; portrait capture clean.
- [ ] Item 7: type-number, inertia and ground-handling tests added and green.
- [ ] Item 8: presets + Auto step-down, bounded cache, device benchmark mode,
      and the 30 FPS claim either proven on a real iPhone 15 Pro or marked
      UNPROVEN in the notes.
- [ ] Actions run is green (tests, capture, Simulator boot, unsigned IPA,
      rolling release). No IPA sent to Tylian.
- [ ] All evidence PNGs come from the scripted capture job, not hand edits.
- [ ] `docs/reviews/pass-2-builder-notes.md` is written and honest.
- [ ] No automatic-fail item from `REALISM-BAR.md` section 5 remains.

## Out of scope for pass 2

- More airports, ATC, career, multiplayer, App Store, TestFlight, IPA
  delivery.
- Replacing the CesiumJS / Three.js / WKWebView stack (keep unless a MUST
  rule cannot be met; say so in the notes first).
- Hardware ray tracing.
