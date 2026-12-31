# RMFS architecture

RMFS has two halves. The **web engine** is a framework-free JavaScript application that runs in any modern browser and is built by Vite. The **iOS shell** is a small SwiftUI app that serves the built web engine from a loopback HTTP server and embeds it in a full-screen WKWebView.

```
┌──────────────────────────── iPhone / iPad ────────────────────────────┐
│  RMFS.app (SwiftUI)                                                   │
│  ┌────────────────────────┐   postMessage("rmfsNative")   ┌─────────┐ │
│  │ WKWebView              │ ─────────────────────────────▶ │ Native  │ │
│  │  Vite bundle (Web/)    │ ◀───────────────────────────── │ Bridge  │ │
│  │  CesiumJS · Three.js   │   __RMFS_NATIVE_FETCH__(…)      │ haptic  │ │
│  └───────────┬────────────┘                                 │ speech  │ │
│              │ http://127.0.0.1:<random>                    │ fetch   │ │
│  ┌───────────▼────────────┐                                 │ storage │ │
│  │ LocalHTTPServer (POSIX)│                                 │ orient. │ │
│  │ serves Web/ folder     │                                 └─────────┘ │
│  └────────────────────────┘                                             │
└─────────────────────────────────────────────────────────────────────────┘
```

## Web engine (`src/`)

| Path | Responsibility |
| --- | --- |
| `main.js` | Boot, menu, planner, hangar, settings, logbook, about, flight launch/exit, render loop. |
| `ui/flight.js` | `FlightController`: loads a phase, runs the simulation tick, mixes touch/keyboard/tilt input, drives the HUD, MCP, cameras, replay, pause, landing summary and crash flow. |
| `ui/plannerMap.js` | SVG great-circle route map on Natural Earth country outlines with SID/STAR previews and drag-to-pick destination. |
| `ui/dom.js` | DOM helpers, toasts, modal system, inline SVG icons. |
| `sim/FlightPhysics.js` | 6-DOF rigid body with gear/ground model, engines, aerodynamics, runway context, failures, touchdown rating. |
| `sim/Autopilot.js` | Flight guidance: AP1, A/THR, HDG, LNAV, ALT, VS, VNAV and ILS APP with LOC/G-S capture, flare, retard and rollout. |
| `sim/GPWS.js` | GPWS modes, callouts and wind-shear/terrain alerts. |
| `sim/Weather.js` | METAR/TAF parsing, caching, synthetic fallback, lighting presets, wind components. AWC requests go through the native bridge on iOS and through the Vite `/awc` proxy in development. |
| `sim/Scenario.js` | Builds a complete phase (runway, gate, 3 NM or 10 NM final) with physics, autopilot and load. |
| `sim/geo.js`, `sim/math.js` | Geodesy, atmosphere, quaternions and vector helpers. |
| `render/GlobeEngine.js` | CesiumJS viewer: Esri imagery/terrain, OSM layers, airport overlay and lights, OSM buildings, weather effects, aircraft model, cameras, traffic, trails and smoke. |
| `render/ModelBuilder.js` | Procedural aircraft GLB builder + canvas livery textures. Model axes: +X nose, +Y up, +Z right; origin at the centre of gravity. |
| `render/HangarPreview.js` | Three.js orbit preview for the hangar. |
| `render/Instruments.js` | 2D canvas PFD, ND and ECAM drawn in a 420-unit logical space. |
| `render/airportOverlay.js` | Runway markings texture and runway/PAPI/approach light primitives. |
| `audio/AudioEngine.js` | WebAudio synthesised engines, wind, clicks and warnings; speech via the bridge or Web Speech. |
| `native/Bridge.js` | JS side of the native bridge with web fallbacks (localStorage, vibration, speech synthesis). |
| `store.js` | Settings, logbook, custom liveries and livery file processing. |
| `data/` | Generated `airports.json`, `aircraft.json`, `liveries.json` plus lookup helpers. |

### State and storage

- `rmfs.settings.v1` — simulator preferences and last selection.
- `rmfs.logbook.v1` — completed flights with landing scores.
- `rmfs.customLiveries.v1` — imported PNG liveries (data URLs).
- `rmfs.weather.v1.<ICAO>` — cached live METAR (10 minute TTL).

On iOS every write is mirrored to `UserDefaults` through the `storeSet` bridge action and re-injected as `window.__RMFS_NATIVE__.storage` before the page loads, so data survives WebView cache resets.

### Flight loop

`FlightController.tick(dt)` is called from the main `requestAnimationFrame` loop while the flight screen is active and not paused:

1. Read input (touch pad, joystick, keyboard, tilt) and smooth it.
2. Step the autopilot (`Autopilot.update(dt)` → control commands or `null`).
3. Mix pilot and autopilot commands, sub-step physics when frames are long.
4. Drain physics/autopilot events (GPWS, failures, configuration, callouts).
5. Update the Cesium aircraft, cameras, traffic, clouds and clock.
6. Draw instruments at ~20 Hz, update HUD, audio, replay snapshots (6 Hz, 60 s) and landing/crash completion.

## Autoland tuning

The approach controller uses a localizer cross-track integrator (`locInt`, `locIntGain`) to null lateral error, a glideslope pitch loop, and a flare law with `flareAdd`, `flareTau`, `flareVsK`, `flareElevP/D` and `flareAglStart`. The procedural tests run takeoff for every aircraft and autoland at three airports in calm and windy weather, checking touchdown rate, centreline error and rollout without a crash.

## iOS shell (`ios/`)

| File | Responsibility |
| --- | --- |
| `project.yml` | XcodeGen spec: target `RMFS`, bundle id `dev.rmfs.app`, iOS 16+, folder reference `Resources/Web`. |
| `RMFS/RMFSApp.swift` | SwiftUI app entry and AppDelegate orientation lock; asks the active window scene to rotate when a flight starts or ends. |
| `RMFS/ContentView.swift` | Full-screen container with the dark launch background. |
| `RMFS/WebAppView.swift` | `WKWebView` host, navigation policy, JS dialogs, crash recovery. |
| `RMFS/LocalHTTPServer.swift` | Loopback-only POSIX HTTP server on `127.0.0.1:<random>` that serves the bundled `Web/` folder with MIME types and path-traversal protection. |
| `RMFS/NativeBridge.swift` | `rmfsNative` message handler: haptics, speech, storage, orientation, idle timer, external URLs, notifications, exit and native `URLSession` fetch for the weather and traffic APIs. |
| `RMFS/HapticsManager.swift` | UIKit feedback generators. |
| `RMFS/SpeechManager.swift` | `AVSpeechSynthesizer` callouts with ducked audio. |
| `RMFS/Info.plist` | Orientations, full screen, ATS loopback exceptions, motion, camera and photo library usage descriptions. |
| `RMFS/Assets.xcassets` | App icon and accent colour. |

### Why a local HTTP server?

CesiumJS loads web workers, WASM and JSON assets with `fetch`/`importScripts`, which browsers block on `file://` URLs. A loopback server gives the page a normal `http://127.0.0.1` origin without exposing anything to the local network.

### Why a native weather fetch?

NOAA's Aviation Weather Center API sends no CORS headers, and the OpenSky Network API only allows its own origin, so a browser `fetch` from the WebView origin is blocked for both. The `fetch` bridge action performs those requests with `URLSession` and returns the body to JavaScript via `window.__RMFS_NATIVE_FETCH__`. In development, Vite proxies `/awc/*` and `/opensky/*` to the same APIs instead.

## Unsigned IPA pipeline

`.github/workflows/ios-ipa.yml` runs on `macos-15`:

1. `npm ci`, `npm test`, `npm run build` → `ios/RMFS/Resources/Web`.
2. `ios/Tests/main.swift` compiles with `LocalHTTPServer.swift` on macOS and checks that assets are served and path traversal is blocked.
3. `xcodegen generate` → `ios/RMFS.xcodeproj`.
4. A Simulator build launches the app and waits for the `RMFS_BOOT_OK` log line that `WebAppView` emits when the WebView finishes loading `index.html` from the local server.
5. `xcodebuild archive` with `CODE_SIGNING_ALLOWED=NO`, `ARCHS=arm64`.
6. Copy `RMFS.app` into `Payload/`, zip to `RMFS-unsigned.ipa`, verify `Web/index.html` is inside.
7. Upload the artifact and refresh the rolling `latest-build` prerelease.

LiveContainer can open the unsigned IPA directly; other sideloading tools can resign it with a free Apple ID.
