# Pass 1 — Real light, a real aircraft, a real cockpit

Status: ready for the builder
Base: commit `b57a90f` on `main` (last code commit `3c79025`).
Target device: iPhone 15 Pro. Build: GitHub Actions. No IPA delivery.

Read first:
- `docs/REALISM-BAR.md` (the rules this pass is judged by; section 3 lists the
  current gaps)
- `docs/SOURCES.md` (free sources and licences only)
- `docs/ARCHITECTURE.md` (current structure)

---

## Goal in one line

Move the app from "working flight simulator with a toy look" to "looks like
MSFS 2024 on a phone at first glance": real light and shadows, volumetric
clouds, a high-detail airliner, a 3D cockpit with live instruments, a clean
in-flight HUD, and 30 FPS or more on an iPhone 15 Pro.

Order matters: do the items in this order and commit after each one, so the
reviewer can see the progress and the Actions run stays green.

---

## Item 0 — Evidence loop first (CI captures + perf overlay)

Why: every later item is judged from screenshots. Today `docs/screenshots/`
has five hand-made images and no script.

Do:
1. Add `scripts/capture-screens.mjs`. It starts the built web app (static
   server on the built `dist/` or Vite preview), opens headless Chromium at an
   iPhone 15 Pro landscape viewport (2556 x 1179 CSS px scaled as needed,
   device scale factor 3, touch on, mobile user agent), sets a fixed weather
   preset, time and aircraft through the app's own settings and URL query or
   test hook, waits until terrain tiles are ready (tile count stops changing
   for 2 s), then writes the PNGs in the bar's section 6 table into
   `docs/screenshots/` as `s1-lowi-golden-hour.png` ... `s7-perf-overlay.png`.
2. Run it in `.github/workflows/ios-ipa.yml` after `npm run build` (add a
   `npx playwright install chromium` step, or use the runner's Chromium).
   Upload the PNGs as a workflow artifact and commit them to `main` only on
   `workflow_dispatch` (do not fight the bot commit loop on every push).
3. Add a real performance overlay (toggle in Settings, hidden by default):
   FPS, 1% low, GPU ms, CPU ms, JS ms, memory if available, tiles in cache.
   The existing FPS chip in `#ft-fps` is visible in normal play; move it
   behind the overlay setting.
4. Write `docs/reviews/pass-1-builder-notes.md`: Actions run URL, commit SHA,
   what was measured, and what is still rough.

Files: `scripts/capture-screens.mjs` (new), `.github/workflows/ios-ipa.yml`,
`index.html`, `src/ui/flight.js`, `src/main.js`, `src/styles/`.

Done when: a fresh Actions run produces the seven PNGs from the built app and
all seven are committed. No hand-edited screenshots.

---

## Item 1 — Real light: sun, shadows, tone mapping, haze, night

Why: rules L1-L5. Today there are no cast shadows, no tone mapping, no
bloom; the night capture is grey and muddy.

Files: `src/render/GlobeEngine.js`, `src/sim/Weather.js`, `src/main.js`
(time-of-day setting), `src/styles/`.

Do:
1. Turn on Cesium shadows: `viewer.shadowMap = true`, `shadowMap.softShadows
   = true`, `shadowMap.size` 2048 on High, 1024 on Low. Set
   `shadows: Cesium.ShadowMode.ENABLED` on the aircraft model and
   `shadows: Cesium.ShadowMode.CAST_ONLY` on ground lights. Tune bias so
   there is no acne on the runway and no floating shadow.
2. Add post-processing through Cesium `PostProcessStage` (WebGL2, runs in
   WKWebView):
   - one final pass with ACES filmic tone mapping and mild exposure (no
     clipping of white paint or cloud tops);
   - a light bloom for the sun disc and night lights (threshold high, radius
     small), not a glow over the whole frame;
   - optional SSAO or a cheap contact-shadow pass if the frame budget allows.
   Turn the chain off on the Low preset and keep it on Medium and above.
3. Sun and moon: keep the real position from date, time and airport lat/lon.
   Verify LOWI 2026-06-21 18:10 CEST against the NOAA solar calculator
   (azimuth and elevation within 1 degree) in a unit test.
4. Aerial perspective: keep Cesium's sky atmosphere and fog, tune fog density
   from visibility (already done in `_applyWeatherLook`), and make sure far
   ridges go blue-grey while the horizon has no hard edge.
5. Night look: dark blue sky, not black. Ground light points glow with a small
   halo; PAPI shows 2 red + 2 white on path.

Done when: the golden-hour, noon and night captures show soft sun shadows on
the runway and aircraft, natural colour and a dark blue night sky (rules
L1-L5, L8-night). A pixel check shows runway white and cloud white below
clip.

---

## Item 2 — Volumetric clouds (replace sprite billboards)

Why: rule L6 and toy-list item 4. Today clouds are billboard sprites made
from a canvas blob in `makeSprites()`.

Files: `src/render/GlobeEngine.js`, new `src/render/CloudPass.js` (or a
GLSL file under `src/render/shaders/`).

Do:
1. Replace `setWeatherClouds` billboards with one of:
   - a raymarched cloud layer as a Cesium `PostProcessStage` (or a custom
     primitive) with a 3D noise density field, sun scattering and
     self-shadowing, rendered at half resolution and upsampled with depth
     awareness; or
   - a dense layered volume of soft, depth-sorted, noise-shaded shells that
     reads as volumetric from cockpit and chase views.
   Sprite cards are not accepted.
2. Lit bright tops, blue-grey shaded bases, feathered edges, silver lining
   when looking toward the sun. At least two layers: cumulus (base from
   METAR cloud base) and a flat high stratus.
3. Cloud cover percent, base height and precipitation come from the weather
   source, so an overcast METAR makes an overcast sky and CAVOK makes a clear
   one.
4. Performance: cloud pass 8 ms GPU or less on High. If it is slower, lower
   the step count or resolution, never the look (no sprites as a fallback).

Done when: captures above, level with and below the cloud deck show cloud
depth, light and shadow; no billboard is visible in any capture (rule L6).

---

## Item 3 — High-detail aircraft exterior

Why: rules A1-A3, A5, A6 and toy-list item 6. The A330-300 model has about
3,300 triangles and reads as a white tube.

Files: `src/render/ModelBuilder.js`, `scripts/build-fleet.mjs`,
`src/data/aircraft.json`, new `assets/models/` for any downloaded glTF,
`docs/CREDITS.md`.

Do:
1. Use a free CC0 or CC-BY 4.0 airliner exterior model that matches the A330-300
   and 737-800 dimensions (see `docs/SOURCES.md` section 2) and is already
   high quality, **or** rebuild the procedural model. Either path must hit:
   - at least 40,000 triangles on the hero aircraft at the closest view, with
     smooth normals and no visible faceting at 5 m;
   - detailed nose, tail cone, wing-body fairing, flap track fairings, engine
     nacelles with inlet lip, fan face and exhaust cone, detailed main and
     nose gear with struts, bogies and tyres, gear doors;
   - windows as geometry or mapped recesses with a dark reflective look.
2. PBR textures generated or downloaded (CC0/CC-BY): base colour, normal,
   roughness and metalness. Panel lines and rivets in the normal map; subtle
   roughness break-up so paint is not plastic. Glass reflects the sky.
3. Keep the 20-variant fleet and 94 liveries working: map each variant to the
   new model (scale or separate meshes per variant), and keep livery text
   sharp and on real panel lines, not stretched.
4. Moving parts: ailerons, elevators, rudder, flaps, spoilers, gear and gear
   doors follow the controls and phase, with a short smooth transit.
5. Enable `shadows: ENABLED` and a contact shadow on the apron.
6. If a downloaded model is used, record author, link and licence in
   `docs/CREDITS.md`. No MSFS, Asobo, payware or GPL models.

Done when: 5 m side, front and 3/4 captures pass A1, A2, A5 and A6; the
hangar preview shows the same high-detail model.

---

## Item 4 — 3D cockpit with live, anchored instruments

Why: rules C1-C4 and toy-list item 7. Today "cockpit" is a nose camera with
two flat 2D canvas panels over the screen. This is the largest gap after the
aircraft model.

Files: `src/render/GlobeEngine.js` (cockpit camera and model),
new `src/render/Cockpit.js`, `src/render/Instruments.js`,
`src/ui/flight.js`, `index.html`, `src/styles/flight.css`.

Do:
1. Build a 3D cockpit for the A330 and the 737 (free CC-BY model or
   procedural geometry) with: glareshield, windshield frame and pillars, side
   windows, overhead panel block, centre pedestal with thrust levers, flap and
   speedbrake levers, sidestick or yoke, seats, and wall/panel textures (CC0
   PBR: matte dark plastic, light grey panels, small labels).
2. Cockpit camera: pilot eye about 1.1-1.3 m above the seat, horizontal FOV
   60-70 degrees (about 65 in the A330), horizon near mid-screen, slight
   head-look offset when the phone is tilted if tilt control is on. The camera
   must never clip through the frame in turbulence.
3. Put the existing PFD, ND and ECAM canvases into the cockpit as the 3D
   display surfaces (emissive screens in the panel), left PFD, centre ND
   under it or beside it as on the type, ECAM on the centre-lower or right
   display. In cockpit view, remove the floating `.inst-panel` overlays from
   the screen. The displays must stay sharp at phone size (render the canvas
   at device pixel ratio and use a high-res texture).
4. Add sunlight through the windshield and a soft glareshield shadow; small
   sky reflection on the glass. Night: autopilot panel and displays glow
   softly and stay readable.
5. Cockpit view is the default for a flight start; chase and other cameras
   stay available.

Done when: `s3-cockpit-cruise.png` passes C1-C4; a left/right/down cockpit
capture shows no missing walls or holes; no flat overlay panel remains in
cockpit view.

---

## Item 5 — Runway, apron and ground detail

Why: rules T3, T7, L7. Today the runway is a drawn texture slab with blurry
markings and no wear.

Files: `src/render/airportOverlay.js`, `src/render/GlobeEngine.js`,
`src/sim/Scenario.js`.

Do:
1. Use Esri World Imagery at the highest available zoom over the airport as
   the real ground; keep the runway overlay only for markings that are not
   visible in the imagery (or align it exactly so there is no double edge).
2. Runway material: asphalt grain normal map, rubber deposits in the
   touchdown zones, slightly worn paint, grass edge that is not a straight
   cut. Raise texture resolution so markings are crisp from 2 m.
3. Check true scale (T3): designators, centreline, touchdown-zone bars,
   aiming points, edge lines, taxiways and apron. PAPI lights on the left of
   RWY 08, 300 m past the threshold, 2 red + 2 white on a 3 degree path.
4. Water: the Inn river with Fresnel sky colour, low-sun glitter and soft
   shore blend.

Done when: `s4-runway-closeup.png` and the LOWI apron capture pass T3, T7 and
L7 against real LOWI photos.

---

## Item 6 — Quiet in-flight HUD

Why: rule U2 and toy-list item 8. The current flight screen is crowded with
large panels, a camera bar, a systems row, a throttle quadrant and a flight
pad, all over the view.

Files: `index.html`, `src/styles/flight.css`,
`src/styles/flight-responsive.css`, `src/ui/flight.js`.

Do:
1. Default flight view shows only: small top pills (route / aircraft, pause,
   camera, settings), small weather message line when needed, and the touch
   controls. No PFD/ND/ECAM overlay in cockpit view (they are in the cockpit
   now) and none in chase view unless the user opens "Instruments".
2. Make the camera bar and the systems row collapsible; keep the throttle
   and flight pad compact and translucent (liquid glass on iOS 26).
3. Keep the FPS chip only under the performance overlay setting.
4. No text clipping or overlap at 2556 x 1179 landscape and at portrait.
   No emoji, no thick neon outlines.

Done when: the in-flight capture at iPhone 15 Pro landscape size passes U2
and U4, and the globe and cockpit fill the screen.

---

## Item 7 — Flight feel and touch controls

Why: rules F1-F4. The physics is already 6-DOF; it must feel heavy and
correct on a phone, and the touch input must be smooth.

Files: `src/sim/FlightPhysics.js`, `src/sim/Autopilot.js`,
`src/ui/flight.js`, `tests/physics.test.mjs`.

Do:
1. Tune the A330-300 and 737-800 against type numbers: A330 rotates about
   150 kt, cruises near M 0.82; 737-800 rotates about 145 kt, cruises near
   M 0.78. Add tests that assert takeoff rotation, climb, cruise and landing
   within 5 % of these.
2. Confirm inertia: a full roll input takes about 2 s to reach 30 degrees
   bank, not a snap. Add a 30 s telemetry test that fails on arcade response.
3. Ground handling: nose-wheel steering and rudder, brakes and autobrake,
   crosswind weathervane, touchdown, bounce and rollout on the centreline.
4. Touch: yoke drag with a smooth non-linear response, a throttle lever with
   fine control near idle, rudder slider. Touching the globe for the camera
   must never move flight controls.
5. Autopilot: modes capture and hold without hunting or overshoot.

Done when: `npm test` passes the new number tests and the touch steps and
values are written in the builder notes.

---

## Item 8 — Performance on iPhone 15 Pro

Why: rules P1-P5. The flight screenshot shows 17 FPS on desktop-class
hardware with the current sprite clouds and low-poly aircraft. The new
lighting, clouds and models will cost more.

Files: `src/render/GlobeEngine.js`, `src/main.js`, Settings UI.

Do:
1. Set clear presets: Low, Medium, High, Auto. High targets 30 FPS or more
   on iPhone 15 Pro at render scale 0.75; Medium must always hold 30 FPS;
   Auto steps down when frame time goes over 33 ms for 3 s.
2. Budgets: terrain and imagery 6 ms, clouds 8 ms, aircraft and cockpit 3 ms,
   post-processing 4 ms at High; total GPU 20 ms or less. Measure with the
   overlay.
3. Tile cache bounded (2 GB max with eviction), async streaming, no main
   thread stall over 50 ms. Airplane-mode fallback shows a low-res world.
4. Report numbers in `docs/reviews/pass-1-builder-notes.md`: FPS, 1% low,
   GPU ms, CPU ms, memory and IPA size. Mark clearly whether they are from a
   real iPhone 15 Pro, the Simulator or a desktop browser. Device numbers are
   required to accept pass 2.

Done when: `s7-perf-overlay.png` shows 30 FPS or more, and the numbers are
written in the notes.

---

## Definition of done for the whole pass

- [ ] Actions run is green (tests, web build, iOS Simulator boot, unsigned
      IPA artifact). No release, no IPA sent to Tylian.
- [ ] The seven evidence captures in `REALISM-BAR.md` section 6 exist and
      come from the scripted capture job.
- [ ] Rules T3-T8, L1-L8, A1-A6, C1-C4, C6, F1-F4, U2-U4, P1-P4 pass on the
      captures and the notes.
- [ ] No automatic-fail item from `REALISM-BAR.md` section 5 is present.
- [ ] `docs/CREDITS.md` lists every source and asset with licence and link.
- [ ] No Microsoft, Asobo, Airbus, Boeing or airline mark is used as RMFS
      branding.
- [ ] `docs/reviews/pass-1-builder-notes.md` is written with the run URL,
      commit SHA, numbers and an honest rough list.

## Out of scope for pass 1

- Weather states beyond clear / scattered / broken plus one overcast and one
  storm capture (full set in pass 2).
- Rain streaks and wet runway reflections (pass 2).
- More airports, ATC, career, multiplayer, App Store, TestFlight, IPA
  delivery.
- Replacing the CesiumJS / Three.js / WKWebView stack. Keep it unless a MUST
  rule cannot be met with it; if that happens, say so in the notes before
  changing the stack.

## Notes and risks

- **WKWebView performance.** WebGL 2 in WKWebView has overhead; test on the
  real phone early. Cut cloud steps and post-processing first, then render
  scale, never the data or the model detail.
- **Model licences.** Only CC0 or CC-BY 4.0 aircraft and cockpit models.
  Check the exact licence on the model page before download. No GPL, no
  payware, no ripped sim content.
- **Imagery terms.** Keep Esri credits visible. Sentinel-2 cloudless (CC BY
  4.0) is the fallback if terms or access change.
- **One step at a time.** Commit after each item. The reviewer reads the
  captures and the notes, not the effort.
