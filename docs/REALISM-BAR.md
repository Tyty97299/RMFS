# RMFS Realism Bar

Version 2.0 — 2026-12-31
Owner: Tylian. Maintained by the realism orchestrator.
Target device: iPhone 15 Pro. Target look: Microsoft Flight Simulator 2024.

This file is the contract between the builder and the reviewer. A pass is
judged against this file, not against effort. Each rule has an ID, a way to
check it, and the pass where it becomes mandatory. **MUST** = blocks
acceptance. **SHOULD** = expected one pass later unless noted.

The bar in one sentence: from the default flight view, a screenshot of RMFS
must be mistaken for MSFS 2024 at first glance by a flight simmer — real
Earth below, a real sky and clouds above, photo-based materials, true scale,
light that behaves like daylight, a real aircraft with a real cockpit, and
smooth controls that feel like an aircraft, not an arcade game. No bloxy,
cartoon, toy or Roblox look anywhere.

---

## 1. Target device and hard limits

From Apple's iPhone 15 Pro tech specs (support.apple.com/en-us/111829):

| Item | Value |
|---|---|
| Display | 6.1-inch OLED, 2556 x 1179 px, 460 ppi, ProMotion up to 120 Hz |
| Chip | A17 Pro: 6-core CPU, 6-core GPU (hardware ray tracing), 16-core Neural Engine |
| Memory | 8 GB RAM |
| Graphics API | Metal 3 |

What this means for RMFS:

- Native resolution is 2556 x 1179. Render scale 0.75 to 1.0 is allowed.
  Below 0.75 the image must still hold crisp edges on the runway and horizon.
- The GPU is a phone GPU. Frame budget at 60 FPS is 16.7 ms; at the 30 FPS
  floor it is 33.3 ms. "MSFS-like" means the same visual language with a
  phone budget: real data, real light, correct colours, no placeholder shapes.
- The app runs a web engine (CesiumJS + Three.js, WebGL 2) inside WKWebView.
  The bar judges the picture and the feel on the phone, not the stack.
  Keep the stack unless a rule cannot be met with it.
- Hardware ray tracing is optional. Do not use it if the frame rate drops
  below 30 FPS. Water, glass and wet runway use screen-space or cube-map
  reflections first.

---

## 2. Reference look (MSFS 2024)

The reviewer compares captures against MSFS 2024 imagery. Reference points:

- Official MSFS 2024 store screenshots (Steam app 2537590):
  https://store.steampowered.com/app/2537590/Microsoft_Flight_Simulator_2024/
- MSFS 2024 flight planner / world map UI captures.
- Community screenshots of the A320neo / 737 / A330 cockpit and the LOWI
  (Innsbruck) approach.

Use them to judge, never to copy. No MSFS, Asobo, Airbus or Boeing artwork,
models, sounds or logos may be bundled. See `docs/SOURCES.md` for allowed
free sources.

---

## 3. Where the build stands today (2026-12-31, commit b57a90f / 3c79025)

Honest review of the current app, from `src/`, `ios/` and
`docs/screenshots/`:

What is already good:

- Real world data: Esri World Imagery and World Elevation 3D, OpenStreetMap
  buildings, OurAirports airports, NOAA weather, OpenSky traffic.
- Working simulation: 6-DOF physics, autopilot and autoland, live METAR,
  planner, logbook, replay, A330/737 fleet data.
- CI is green: 17/17 tests, web build, iOS Simulator boot, unsigned IPA.
- Menu, planner, hangar and summary screens are clean and readable.

What blocks realism today:

- Aircraft are procedural low-poly models (A330-300 has about 3,300
  triangles). They read as smooth white tube + wings, with a flat livery
  texture, no panel lines, no rivets, no interior, no shadows. This is the
  single biggest toy signal.
- No 3D cockpit exists. "Cockpit" view is a nose camera with two flat 2D
  canvas panels (PFD, ND, ECAM) floating over the left of the screen.
- Clouds are billboard sprites made from a canvas blob. No volume, no
  shadowing, no silver lining.
- No post-processing: no filmic tone mapping, no bloom, no ambient
  occlusion. Night scene is grey-muddy, runway and city lights are dots and
  blocks, sky above the horizon is a dark curtain.
- Runway is a drawn texture slab: markings are blurry at 3 m, no rubber, no
  asphalt grain, no crosswind-blown grass edge.
- No cast shadows anywhere (`shadows: DISABLED` on the aircraft model).
- In-flight HUD is heavy: large PFD/ND panels, camera bar, systems row,
  throttle and flight pad cover much of the view; FPS chip reads 17 FPS.
- No capture loop in CI. `docs/screenshots/*.png` are hand-made and only five
  exist; there is no proof of what the app shows at LOWI, at night, in
  storm, or with the perf overlay on.
- Never run on a real iPhone 15 Pro. All numbers are desktop or Simulator.

Realism score for this build: **3 / 10**. It is a working flight simulator
with real world data; it does not yet look or feel like MSFS.

---

## 4. Checkable rules

### A. Terrain and imagery quality (T)

| ID | Rule | How to check | Level |
|---|---|---|---|
| T1 | Ground uses real satellite imagery at high zoom near the airport (zoom 18-19): roads, fields, roofs, riverbanks, apron concrete are readable. No flat-coloured or blurred ground. | Airport screenshot + 3 km around it. | MUST (met in b57a90f, keep) |
| T2 | Terrain comes from real elevation data. The LOWI valley, the Inn river and the Nordkette read like the real place. No smooth blobs, no exaggeration above 1.5x, 1.0x preferred. | Ridge line vs real map; LOWI approach capture. | MUST (met, keep) |
| T3 | True metric scale: LOWI RWY 08/26 is 2,000 m x 45 m, heading 081/261. A330-300 is 63.66 m long, 60.30 m span, 16.83 m tall; 737-800 is 39.47 m long, 35.79 m span. Runway designators about 6 m x 18 m, centreline 0.9 m wide. | Capture with scale overlay or known distances. | MUST |
| T4 | No visible tile seams, texture repetition or pop-in within 5 km of the airport. Distance blends into a softer level without a hard rectangle. | Three captures on a 5 km line. | MUST |
| T5 | Buildings use real OSM footprints and heights, with muted wall/roof materials. No bright boxes, no grid of cubes. Where no footprint exists, there must be no invented box. | Ramp and city captures. | MUST |
| T6 | Vegetation is clustered from land cover, varied in height and olive/mid-green colour, soft edges. No lollipop or sphere trees, no neon green. | Valley and forest edge capture. | MUST |
| T7 | Water (Inn river, lakes, sea) shows sky colour by view angle (Fresnel), sun glitter when the sun is low, and a soft shoreline blend. Not a flat blue sheet. | River capture into and away from the sun. | MUST |
| T8 | Night ground: towns read as warm and cool light clusters tied to roads and buildings; runway edge, threshold, centreline and PAPI lights have correct colour (PAPI 2 red + 2 white on path), small glow and true spacing. | Night approach capture. | MUST |

### B. Lighting and time of day (L)

| ID | Rule | How to check | Level |
|---|---|---|---|
| L1 | Sky is physically lit scattering: deep blue zenith, pale horizon, warm glow near a low sun, smooth darkening at dusk, dark blue (not black) at night. No banding, no flat gradient dome. | Captures at 08:00, 13:00, 18:10 and 21:30 local at LOWI. | MUST |
| L2 | Sun direction comes from the real date, time and airport coordinates. Shadows agree with the sun. | Sun position vs NOAA solar calculator for LOWI (47.260 N, 11.344 E); shadow check in captures. | MUST |
| L3 | Filmic tone mapping (ACES or equal) with mild exposure. White paint and cloud tops do not clip. Colours are natural, not oversaturated. | Pixel sample of runway white, cloud white and grass; histogram. | MUST |
| L4 | Sun shadows on terrain, runway, buildings and aircraft, with soft edges and contact darkening under wheels and trees. No shadow acne, no peter-panning. | Low-sun and noon captures. | MUST |
| L5 | Aerial perspective: distant ridges lose contrast and shift blue-grey; visibility limits the horizon smoothly; no far cut edge. | 30 km mountain view capture. | MUST |
| L6 | Clouds look volumetric: bright sunlit tops, blue-grey shaded bases, feathered edges, silver lining near the sun, real depth when flown past and through. At least a cumulus layer and a flat stratus layer. No sprite cards, no blurred blobs, no repeating pattern. | Captures above, level with and below the cloud deck. | MUST |
| L7 | Runway and apron show wear: rubber at touchdown, asphalt grain, slightly worn paint, grass edge. Not a clean grey slab. | Capture 2 m above the runway. | MUST |
| L8 | Weather states are visible and distinct: clear, few, scattered, broken, overcast, rain, storm, with live cloud and wind values from a free source. Rain shows streaks and a wet runway with reflections. | One capture per state. | MUST (rain and storm from pass 2) |

### C. Aircraft exterior (A)

| ID | Rule | How to check | Level |
|---|---|---|---|
| A1 | Exterior models have smooth, high-detail silhouettes at 3 m and at 50 m: curved nose and tail cone, wing-body fairing, flap track fairings, engine nacelles with inlet lip and exhaust cone, detailed landing gear with struts and wheels, windows as real geometry or mapped recesses. At least 40,000 triangles on the hero aircraft at the closest view, with no faceted edge visible. | Side, front and 3/4 close captures at 5 m. | MUST |
| A2 | PBR materials: base colour, normal, roughness and metalness maps on fuselage, wings, engine and gear. Glossy paint, metallic bare metal, matte rubber, glass that reflects the sky. Subtle panel lines and rivets. Not plastic, not flat colour. | 3 m close-ups of paint, wing leading edge, tyre and window. | MUST |
| A3 | Liveries sit on the real panel layout: titles and cheatlines are sharp at phone size, not stretched, not mirrored, not blurred. No real airline logo needs to be exact; fictional versions are fine. | Hangar and in-flight capture. | MUST |
| A4 | Surfaces move: ailerons, elevators, rudder, flaps, spoilers and gear move with the controls and the phase. Nav, beacon, strobe and landing lights show at the right time with a small glow. | Capture with controls deflected; night light capture. | MUST (lights from pass 2) |
| A5 | Propeller or fan: engine fan faces are modelled; intake is dark with a visible spinner. No flat disc. | Front 3/4 engine capture. | MUST |
| A6 | The aircraft receives and casts shadows, and its contact shadow grounds it on the apron. | Ramp capture at 09:00 and 18:00. | MUST |

### D. Cockpit and instruments (C)

| ID | Rule | How to check | Level |
|---|---|---|---|
| C1 | Pilot eye view: camera at pilot eye height (about 1.1-1.3 m above the seat), horizontal FOV 60-70 degrees, horizon near mid-screen. | Cockpit capture vs MSFS 2024 A330 / 737 cockpit reference. | MUST |
| C2 | A real 3D cockpit: glareshield, window frames and pillars, side windows, overhead panel block, centre pedestal with thrust levers and flap lever, control yokes or sidesticks, seat, panel textures with labels and screws. No flat painted overlay, no floating 2D panels. | Cockpit captures looking forward, left, right and down. | MUST |
| C3 | Instruments are live and legible at phone size: PFD (speed tape, attitude, altitude, VS, heading, FMA), ND (route, waypoints, range rings), ECAM/EICAS (engine and systems). Values are correct for the current state. Displays sit inside the 3D cockpit at the right positions. | Read values at known flight states; compare with the aircraft reference. | MUST |
| C4 | Cockpit glass has subtle reflections; light and shadow fall into the cockpit (glareshield shadow, sun through the windshield). | Cockpit into-sun and low-sun captures. | MUST |
| C5 | Cockpit lighting at night: dimmable panel and display glow, dark but readable, never crushed black. Turbulence adds small airframe buffet. Camera never clips through geometry. | Night cockpit capture; turbulence clip. | SHOULD |
| C6 | Chase, wing, tower and drone cameras are smooth and damped. Drag-to-orbit and pinch work only on the globe, never on the panels. | One capture per camera; touch check. | MUST |

### E. Flight model feel (F)

| ID | Rule | How to check | Level |
|---|---|---|---|
| F1 | Flight model is real 6-DOF with pitch, roll and yaw inertia, lift, drag, thrust, flap and gear effects, ground effect, stall, crosswind and runway handling. No instant roll, no instant stop. | Telemetry log of a 30 s roll and pitch input; test suite. | MUST |
| F2 | Numbers match the type: A330-300 rotates about 150 kt and cruises near M 0.82; 737-800 rotates about 145 kt and cruises near M 0.78; approach speeds follow flap setting. Takeoff and landing feel heavy, not snappy. | In-app telemetry vs type data; tests. | MUST |
| F3 | Ground handling: nose-wheel steering, brakes and autobrake, rolling friction, crosswind weathervane, touchdown, bounce and rollout on the centreline. | Autoland and manual landing telemetry. | MUST |
| F4 | Touch controls: a yoke or stick drag with smooth non-linear response, a throttle lever with fine control, rudder slider; on-screen controls never fire by accident when the camera is touched. | Touch test steps with values; 30 s response trace. | MUST |
| F5 | Systems feel real: gear and flap transit times and limits, spoiler and speedbrake, engine spool lag, autopilot modes that capture and hold without hunting. | Checklist run with values. | SHOULD |

### F. HUD, menus and app shell (U)

| ID | Rule | How to check | Level |
|---|---|---|---|
| U1 | Quiet MSFS-like style: charcoal glass, thin separators, small caps labels, SF Pro (or a free close match), one accent colour. Apple liquid glass where it fits on iOS 26. No emoji, no comic fonts, no thick neon outlines, no huge gradient buttons. | UI captures vs MSFS 2024 planner / world map. | MUST |
| U2 | In-flight view is clean by default: no large instrument panels floating over the globe. The PFD/ND/ECAM live in the cockpit; in chase view they are hidden or reduced to a small optional strip. Pause, camera, settings and messages are small translucent pills. No FPS chip in normal play (overlay only when enabled). | In-flight capture at iPhone 15 Pro landscape size. | MUST |
| U3 | World map / planner uses real coastlines and terrain, airport markers, route line, aircraft card, live weather tile and "Start flight". No fake map. | Planner capture. | MUST (largely met, keep) |
| U4 | Menu, hangar, planner and summary share one visual system and one layout grid. No clipped or overlapping text at iPhone 15 Pro landscape and portrait. | Captures at 2556 x 1179 and portrait. | MUST |
| U5 | Loading shows real progress (tiles ready, scenery loaded). No fake splash and no long black screen. Credits visible in settings and README. | Cold-launch screen recording. | SHOULD |

### G. Performance on iPhone 15 Pro (P)

| ID | Rule | How to check | Level |
|---|---|---|---|
| P1 | Sustained 30 FPS minimum, 45-60 FPS target, 1% low 24 FPS or more, on iPhone 15 Pro, render scale 0.75-1.0, in the acceptance scenes. | Perf overlay capture over 60 s on the device. | MUST |
| P2 | GPU frame 20 ms or less and CPU frame 8 ms or less at the 30 FPS floor. | Perf overlay and Xcode GPU capture summary. | MUST |
| P3 | App memory 1.5 GB or less. Install size 200 MB or less before cached tiles. Tile cache bounded with eviction. | Memory gauge; IPA size. | MUST |
| P4 | Tile streaming is async and cached. No main-thread stall over 50 ms. Airplane mode shows a low-res world, never blank or checkerboard. | Hitch log; offline capture. | MUST |
| P5 | A 10-minute flight keeps FPS within 80% of the first minute (thermal). | Perf log with timestamps. | SHOULD |
| P6 | GitHub Actions is green on every push and builds the unsigned IPA artifact. No release and no IPA delivery to Tylian while the IPA gate below is closed. | Actions run URL and commit. | MUST |

---

## 5. Automatic fail (toy list)

Any one of these fails the pass, even if everything else is good:

1. Flat-coloured or vertex-coloured ground, or ground without real imagery.
2. Untextured grey boxes for buildings.
3. Sphere, capsule, cone or lollipop trees; neon green vegetation.
4. 2D sprite clouds, flat white sky, or a visible sky seam.
5. Oversaturated "mobile game" palette, or crushed black night.
6. A low-poly aircraft (under 10,000 triangles on the hero model) or a
   visible flat/faceted silhouette at 5 m.
7. A cockpit view that is only a nose camera with flat overlay panels.
8. HUD with emoji, cartoon icons or comic fonts; panels covering the view.
9. Copying MSFS, Asobo, Airbus, Boeing or airline artwork, models, sounds or
   logos as RMFS branding.
10. Paying for anything: every data source, asset and tool must be free and
    licence-compatible, with credit in `docs/CREDITS.md`.

---

## 6. Required evidence for every pass

The builder must commit real captures from the built app to
`docs/screenshots/` (or `docs/reviews/evidence/pass-<N>/`) through a scripted
CI capture job, plus `docs/reviews/pass-<N>-builder-notes.md` with the Actions
run URL, commit SHA, measured numbers and an honest list of what is still
rough. Hand-made captures are not accepted as evidence.

| File | Scene |
|---|---|
| `s1-lowi-golden-hour.png` | Final RWY 08, 3 nm out, 3,000 ft, 18:10 local, chase view |
| `s2-lowi-apron-chase.png` | LOWI apron, chase view 5 m from aircraft, 09:00 local |
| `s3-cockpit-cruise.png` | Cockpit view at 2,000 ft AGL over the Inn valley, 13:00 local |
| `s4-runway-closeup.png` | 2 m above RWY 08 threshold, looking down the runway |
| `s5-night-approach.png` | Night approach RWY 08, 2 nm out, 600 ft AGL |
| `s6-overcast-4000ft.png` | 4,000 ft over the valley, overcast or storm preset |
| `s7-perf-overlay.png` | s1 view with the performance overlay on |

Device numbers (real iPhone 15 Pro) are required for pass 2 acceptance. Until
then, label Simulator or desktop numbers clearly as "not device".

---

## 7. IPA gate

The unsigned IPA is a build proof only. It may be handed to Tylian as a
finished product only when:

1. Pass 1 and pass 2 are accepted against this bar.
2. All seven evidence captures are re-taken on the final code and pass every
   MUST rule.
3. FPS, frame time and memory are measured on a real iPhone 15 Pro.
4. Tylian agrees that the screenshots look like MSFS on a phone.

Until then, Tylian gets screenshots and numbers, not an IPA.
