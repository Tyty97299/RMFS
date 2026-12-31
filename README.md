# RMFS — Real Mobile Flight Simulator

An open-source flight simulator for iPhone and iPad. RMFS wraps a real-world 3D globe (CesiumJS, Esri imagery and elevation, OpenStreetMap) in a native SwiftUI app and adds a 6-DOF flight model, the complete Airbus A330 and Boeing 737 families, live weather, a glass cockpit and an autopilot that can land the aircraft for you.

[![License: MIT](https://img.shields.io/badge/license-MIT-3fd4ff.svg)](LICENSE)
![Platform](https://img.shields.io/badge/platform-iOS%2016%2B-0a84ff.svg)
![Web engine](https://img.shields.io/badge/web%20engine-Vite%208%20%2B%20CesiumJS-646cff.svg)
![No API keys](https://img.shields.io/badge/API%20keys-none-46f59e.svg)

![RMFS flight screen](docs/screenshots/flight.png)

## Features

- **Real world, no API keys.** Esri World Imagery and World Elevation 3D for satellite imagery and terrain, OpenStreetMap for street tiles and Overpass buildings, OurAirports for 764 airports with real runways, headings, frequencies and navaids.
- **Fleet of 20 aircraft.** Seven Airbus A330 variants (A330-200, A330-200F, A330-300, A330-800neo, A330-900neo, BelugaXL, MRTT) and thirteen Boeing 737 variants (737-100 through 737-900, 737 MAX 7/8/9/10). Every variant has its own dimensions, mass, engines, V-speeds, flap schedules and procedural 3D geometry.
- **94 liveries + custom PNG import.** Airline, factory, cargo and special schemes, filtered per airframe (for example the BelugaXL and MRTT only show their own liveries). Import any PNG as a custom livery from the Hangar.
- **6-DOF flight physics.** Lift, drag, thrust, ground effect, crosswind, brakes and autobrake, spoilers, reverse thrust, pushback, gear and flap limits, stall, overspeed, hard landing and crash detection.
- **Autopilot and ILS autoland.** AP1, A/THR, HDG, LNAV, ALT, VS, VNAV and full APP mode with localizer, glideslope, flare, retard and rollout. Tested to touch down softly with the aircraft centred on the runway.
- **Glass cockpit overlay.** Live PFD, ND and ECAM canvases, flight control unit (MCP) panel, systems bar, throttle quadrant with TO/GA, FLX, CLB, IDLE and REV detents, on-screen stick and rudder, optional device tilt controls.
- **Live weather.** NOAA Aviation Weather Center METAR and TAF (cached for 10 minutes, with deterministic simulated fallback offline). Wind, gusts, turbulence, clouds, visibility, rain and snow affect both visuals and physics. Lighting presets: live, dawn, day, dusk, night.
- **Flight planner.** Search 764 airports, swap origin and destination, pick runways, adjust fuel and payload, see a great-circle route map with SID/STAR previews, distance, bearing, ETA and trip fuel estimate.
- **Cameras.** Cockpit/nose, chase, wing left, wing right, tower, flyby and drone cameras, with drag-to-orbit and pinch zoom on chase and drone views.
- **Ground ops and failures.** Start at the gate with pushback, start on a runway, or fly a 3 NM / 10 NM final approach. Trigger engine flameout, stuck gear, jammed flaps, hydraulic leak, bird strike or display loss from the pause menu.
- **Landing grading, replay and logbook.** Every touchdown is rated (Butter, Smooth, Firm, Hard, Very hard), scored and saved to the logbook. Instant replay lets you watch the last 60 seconds again.
- **Native iOS shell.** SwiftUI, WKWebView, a loopback-only local HTTP server for the bundled web engine, UIKit haptics, AVSpeechSynthesizer callouts, UserDefaults storage mirror, orientation lock and idle timer control.

| Planner | Hangar |
| --- | --- |
| ![Planner](docs/screenshots/planner.png) | ![Hangar](docs/screenshots/hangar.png) |

| Touchdown summary | Main menu |
| --- | --- |
| ![Summary](docs/screenshots/summary.png) | ![Menu](docs/screenshots/menu.png) |

## Download the unsigned IPA

Every push builds an **unsigned** `RMFS-unsigned.ipa` on GitHub Actions (macOS runner, no Apple developer account needed).

1. Open the [**latest-build** release](../../releases/tag/latest-build) and download `RMFS-unsigned.ipa`, or download the `RMFS-unsigned-ipa` artifact from the latest workflow run.
2. Open the IPA with **LiveContainer** on your iPhone or iPad.
3. Alternative: sign it with AltStore, SideStore, Sideloadly, TrollStore or your own development certificate and install it.

The app targets iOS 16 or later and requires an internet connection for imagery, terrain and live weather (weather falls back to simulated data offline).

## Controls

**Touch**

- **Throttle quadrant** (right edge): drag the lever or tap **TO/GA**, **FLX**, **CLB**, **IDLE**, **REV**. Reverse only works on the ground below 100 kt.
- **Flight control pad** (bottom left): press and hold the arrow buttons to pitch and roll. The slider below is the rudder; on the runway it steers the nose wheel.
- **Systems bar** (bottom): gear, flaps, spoilers, speed brake, autobrake, parking brake, pushback and ECAM.
- **AP** (top right): opens the flight control unit for AP1, A/THR, LNAV, VNAV, APP, SPD/MACH, HDG, ALT and VS.
- **Camera bar** (top): switch views. Drag on the globe in chase or drone view to orbit; pinch to zoom.
- **Pause** (top left): reposition to a final approach or the runway/gate, change fuel and payload, trigger failures, start instant replay or exit.

**Keyboard (desktop browser)**

| Key | Action |
| --- | --- |
| `W` / `S` or `↑` / `↓` | Pitch down (push) / pitch up (pull) |
| `A` / `D` or `←` / `→` | Roll left / right |
| `Q` / `E` | Rudder left / right |
| `Shift` / `Ctrl` | Throttle up / down |
| `B` | Wheel brakes |
| `G` | Gear |
| `F` / `V` | Flaps down / up |
| `T` | Toggle tilt controls |
| `C` | Cycle camera |
| `1`–`7` | Cameras: cockpit, chase, wing left, wing right, tower, flyby, drone |
| `P` or `Esc` | Pause menu |

## Fleet

| Family | Variants |
| --- | --- |
| Airbus A330 | A330-200, A330-200F, A330-300, A330-800neo, A330-900neo, BelugaXL, MRTT |
| Boeing 737 | 737-100, 737-200, 737-300, 737-400, 737-500, 737-600, 737-700, 737-800, 737-900, 737 MAX 7, 737 MAX 8, 737 MAX 9, 737 MAX 10 |

Fleet data lives in [scripts/build-fleet.mjs](scripts/build-fleet.mjs) and generates `src/data/aircraft.json` and `src/data/liveries.json`. Airport data is generated from OurAirports by [scripts/build-airports.mjs](scripts/build-airports.mjs) → `src/data/airports.json`.

## Real-world data and attribution

| Data | Source | Notes |
| --- | --- | --- |
| Satellite imagery | Esri World Imagery | Keyless; OpenStreetMap tiles as fallback and optional street map |
| Terrain | Esri World Elevation 3D | Keyless; flat ellipsoid fallback |
| Airports, runways, frequencies, navaids | [OurAirports](https://ourairports.com/data/) (public domain) | 764 major airports bundled |
| Buildings | OpenStreetMap via Overpass API | Best-effort; real building heights near the active airport |
| Weather | [NOAA Aviation Weather Center](https://aviationweather.gov/) METAR and TAF | Keyless; proxied in dev and fetched natively on iOS |
| Live traffic | [OpenSky Network](https://opensky-network.org/) | Optional, keyless anonymous API; fetched natively on iOS and proxied in dev, falling back to local AI traffic |
| Country outlines | Natural Earth via `world-atlas` | Rendered with `d3-geo` |

Map data © OpenStreetMap contributors. Imagery and elevation © Esri and its partners. Weather data courtesy of NOAA. Traffic data from the OpenSky Network. RMFS is not affiliated with or endorsed by any of these providers, Airbus, Boeing or any airline. Airline names and colours are used only to describe fictional liveries.

## Tech stack

- **Web engine:** Vite 8, CesiumJS 1.148, Three.js 0.188 (hangar preview and procedural aircraft/livery builder), d3-geo + topojson + world-atlas (planner map), `@fontsource` fonts (Inter, Barlow Condensed, JetBrains Mono).
- **Simulation:** custom 6-DOF flight physics, autopilot/flight guidance, GPWS, weather and scenario modules in plain ES modules (no framework).
- **iOS shell:** SwiftUI + WKWebView, XcodeGen project, loopback local HTTP server in Swift (POSIX sockets, no Network framework), native bridge for haptics, speech, URLSession fetching (weather and traffic), UserDefaults storage and orientation.
- **CI:** GitHub Actions builds, tests, archives and packages the unsigned IPA on every push.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for how the pieces fit together.

## Development

Requirements: Node.js 22+ and npm. Xcode 15+ and XcodeGen (`brew install xcodegen`) are only needed for the iOS app.

```bash
npm ci                 # install web dependencies
npm run dev            # Vite dev server at http://localhost:3000 (proxies the weather API)
npm test               # Node test runner: physics, autoland, weather parsing, data
npm run build          # builds the web engine into ios/RMFS/Resources/Web
```

Open `http://localhost:3000` in a desktop or mobile browser to run the full simulator without Xcode. On the web, live weather uses the Vite dev proxy (`/awc`) because the NOAA API sends no CORS headers, and live traffic uses the `/opensky` proxy because OpenSky only allows its own origin. Inside the iOS app the same requests go through the native URLSession bridge.

### Build the unsigned IPA locally

```bash
npm ci
npm run build
cd ios
xcodegen generate
xcodebuild archive -project RMFS.xcodeproj -scheme RMFS -configuration Release \
  -sdk iphoneos -destination 'generic/platform=iOS' -archivePath "$PWD/build/RMFS.xcarchive" \
  ARCHS=arm64 ONLY_ACTIVE_ARCH=NO CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO
mkdir -p Payload && cp -R build/RMFS.xcarchive/Products/Applications/RMFS.app Payload/
zip -qry ../RMFS-unsigned.ipa Payload
```

### CI

[`.github/workflows/ios-ipa.yml`](.github/workflows/ios-ipa.yml) runs on every push and on demand:

1. `npm ci`, `npm test`, `npm run build`.
2. Smoke-tests the Swift local HTTP server on macOS, then runs `xcodegen generate` and a Simulator boot test that launches the app and waits for the WebView to load `index.html` from the local server.
3. Runs `xcodebuild archive` with code signing disabled and packages `Payload/RMFS.app` into `RMFS-unsigned.ipa`.
4. Uploads the `RMFS-unsigned-ipa` artifact and refreshes the rolling `latest-build` prerelease.

## Limitations and disclaimer

RMFS is for entertainment and education. It is not a certified training device and must not be used for real-world navigation or flight operations. Airport geometry comes from open data and is simplified; SID/STAR procedures are shown as 25–36 NM previews only. Live traffic depends on the public OpenSky API and may be rate limited or empty. Weather falls back to simulated conditions when NOAA is unreachable.

## License

MIT © RMFS contributors. See [LICENSE](LICENSE).
