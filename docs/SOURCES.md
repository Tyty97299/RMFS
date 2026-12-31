# RMFS — allowed free data and asset sources

Version 2.0 — 2026-12-31. Maintained by the realism orchestrator.
Rule from Tylian: **free tools, free data, free assets only. Never suggest
anything paid.** Every source below is free to use with the licence and credit
shown. Add new sources to this file and to `docs/CREDITS.md` before use.

## 1. Data already in the app (keep and credit)

| Need | Source | Link | Licence / terms | Credit text |
|---|---|---|---|---|
| Satellite imagery | Esri World Imagery | https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer | Free to display with attribution to Esri and its imagery partners. Check Esri terms before any public release; keep Sentinel-2 as a switchable fallback. | Imagery © Esri and partners |
| Elevation | Esri World Elevation 3D | https://elevation3d.arcgis.com/arcgis/rest/services/WorldElevation3D/Terrain3D/ImageServer | Same as above. | Elevation © Esri and partners |
| Airports, runways, frequencies, navaids | OurAirports | https://ourairports.com/data/ | Public domain | OurAirports |
| Buildings, roads, land use | OpenStreetMap via Overpass API | https://overpass-api.de/api/interpreter | ODbL 1.0. Credit required. Do not bulk-download; cache and use a real User-Agent. | © OpenStreetMap contributors |
| Street tiles (optional layer) | OpenStreetMap standard tiles | https://tile.openstreetmap.org/ | ODbL; tile usage policy forbids heavy automated use. | © OpenStreetMap contributors |
| Aviation weather | NOAA Aviation Weather Center METAR/TAF | https://aviationweather.gov/data/api/ | US Government work, public domain | Weather data courtesy of NOAA |
| Live traffic (optional) | OpenSky Network | https://opensky-network.org/ | Free anonymous API, rate limited; open data | Traffic data from the OpenSky Network |
| Country outlines (planner map) | Natural Earth via `world-atlas` npm package | https://www.naturalearthdata.com/ | Public domain | Natural Earth |

## 2. Free sources to add for realism work

| Need | Source | Link | Licence | Notes |
|---|---|---|---|---|
| Global cloud-free imagery fallback | Sentinel-2 cloudless 2024 (EOX) | https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2024_3857/default/g/{z}/{y}/{x}.jpg | CC BY 4.0 | Credit "Sentinel-2 cloudless by EOX". 10 m ground detail: use for far rings and offline fallback, not for airport close-ups. |
| Elevation fallback | AWS Terrain Tiles (Terrarium PNG) | https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png | Open data (registry.opendata.aws/terrain-tiles) | Good fallback if Esri elevation fails. |
| PBR materials (metal, paint, rubber, asphalt, concrete, fabric, leather) | Poly Haven | https://polyhaven.com/ | CC0 | Textures and HDRIs. Free, no attribution required, credit anyway. |
| PBR materials | ambientCG | https://ambientcg.com/ | CC0 | Metal, plastic, rubber, asphalt, grunge normal maps. |
| HDRI for hangar / studio reflections | Poly Haven HDRIs | https://polyhaven.com/hdris | CC0 | Use for liveries and hangar reflections. |
| Aircraft 3D models (exterior or cockpit parts) | Sketchfab, filter Downloadable + CC0 or CC BY | https://sketchfab.com/features/free-3d-models | CC0 or CC BY 4.0 only | Check the exact licence on the model page. CC BY needs credit and a licence link in `docs/CREDITS.md`. Quality must meet bar A1; reject low-poly or stylised models. |
| 3D model repositories and viewers | Khronos glTF-Sample-Assets, Three.js examples | https://github.com/KhronosGroup/glTF-Sample-Assets | Mixed, per asset | Useful to test PBR and glTF loading. Not aircraft content. |
| Fonts | Inter, Barlow Condensed, JetBrains Mono (already bundled via @fontsource) | https://fontsource.org/ | SIL OFL 1.1 | Keep. SF Pro on iOS through system font. |
| Solar position reference | NOAA Solar Calculator | https://gml.noaa.gov/grad/solcalc/ | Public reference | Used to verify sun position, not bundled. |
| Runway marking reference | FAA AIM and ICAO Annex 14 | https://www.faa.gov/air_traffic/publications/atpubs/aim_html/ | Reference only | Designator 6 m x 18 m, centreline 0.9 m wide on code 3/4 runways. |
| Web rendering engine | CesiumJS | https://cesium.com/platform/cesiumjs/ | Apache 2.0 | Keep. |
| 3D engine | Three.js | https://threejs.org/ | MIT | Keep. |
| Screenshot job | Playwright (headless Chromium) | https://playwright.dev/ | Apache 2.0 | Free; use in CI for evidence captures. |

## 3. Reference look (do not copy into the app)

| Reference | Link | Use |
|---|---|---|
| MSFS 2024 official store screenshots | https://store.steampowered.com/app/2537590/Microsoft_Flight_Simulator_2024/ | Judge sky, clouds, light, terrain, aircraft finish. |
| MSFS 2024 flight planner / world map | Microsoft Flight Simulator news and community captures | Judge menu and map style. |
| iPhone 15 Pro tech specs | https://support.apple.com/en-us/111829 | Judge performance targets. |
| LOWI Innsbruck charts and photos | Public airport photos, OurAirports runway data | Judge the approach, runway and valley. |

## 4. Forbidden

- MSFS, Asobo, Airbus, Boeing or airline artwork, models, sounds, liveries,
  logos or trademarked names used as RMFS branding.
- Payware assets, paid stock, paid map services, or API keys that need a paid
  plan.
- GPL-licensed models or code copied into the app bundle (for example
  FlightGear aircraft models). Linking to GPL tools is fine; bundling is not.
- Low-poly stylised asset packs (Kenney, Quaternius and similar) as visible
  aircraft, buildings or trees. They fail the toy list.
- Scraping Google, Apple, Bing or Mapbox tiles.
- Bulk tile downloads from public tile servers. Fetch on demand with a cache
  and a real User-Agent.

## 5. LOWI Innsbruck baseline (from OurAirports).

- Runway 08/26: 6,562 ft x 148 ft = 2,000 m x 45 m, asphalt, lighted.
- Threshold 08: 47.258801 N, 11.330922 E, elevation 1,913 ft.
- Threshold 26: 47.261632 N, 11.357028 E, elevation 1,900 ft.
- Headings: 081 and 261 degrees.
- The field sits in the Inn valley; the Nordkette range is to the north, the
  city of Innsbruck to the east.
