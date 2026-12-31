import * as Cesium from "cesium";
import { buildAirportOverlay, buildRunwayLights } from "./airportOverlay.js";
import { CloudPass } from "./CloudPass.js";
import { buildAircraftGLB, glbCacheKey } from "./ModelBuilder.js";
import { destinationPoint, toRad, wrap360, clamp } from "../sim/geo.js";
import { timeForPreset, lightingPhase, solarPosition } from "../sim/Weather.js";
import { Bridge } from "../native/Bridge.js";

const ESRI_IMAGERY = "https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer";
const ESRI_TERRAIN = "https://elevation3d.arcgis.com/arcgis/rest/services/WorldElevation3D/Terrain3D/ImageServer";
const OSM_TILES = "https://tile.openstreetmap.org/";
const OVERPASS = "https://overpass-api.de/api/interpreter";

export const QUALITY_PRESETS = {
  low: { label: "Low", sse: 3.2, resScale: 0.62, tileCache: 120, antialias: false, fx: false, shadowSize: 1024, trafficLimit: 8, cloudMax: 14 },
  medium: { label: "Medium", sse: 2.2, resScale: 0.8, tileCache: 200, antialias: true, fx: true, shadowSize: 1024, trafficLimit: 14, cloudMax: 26 },
  high: { label: "High", sse: 1.5, resScale: 1.0, tileCache: 320, antialias: true, fx: true, shadowSize: 2048, trafficLimit: 22, cloudMax: 36 },
  ultra: { label: "Ultra", sse: 1.05, resScale: 1.0, tileCache: 460, antialias: true, fx: true, shadowSize: 2048, trafficLimit: 30, cloudMax: 48 },
};

// Final-pass ACES filmic tone map (runs on the LDR scene texture; no channel clips white paint or cloud tops).
const ACES_TONEMAP_FS = `
uniform sampler2D colorTexture;
uniform float exposure;
uniform float saturation;
in vec2 v_textureCoordinates;
vec3 rmfsAces(vec3 x) {
  const float a = 2.51; const float b = 0.03; const float c = 2.43; const float d = 0.59; const float e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}
void main() {
  vec4 src = texture(colorTexture, v_textureCoordinates);
  vec3 lin = pow(src.rgb, vec3(2.2)) * exposure;
  vec3 mapped = rmfsAces(lin * 0.82);
  float l = dot(mapped, vec3(0.2126, 0.7152, 0.0722));
  mapped = mix(vec3(l), mapped, saturation);
  out_FragColor = vec4(pow(clamp(mapped, 0.0, 1.0), vec3(1.0 / 2.2)), src.a);
}
`;

// Small-radius glow for the sun disc and night lights (high threshold, 16 taps over two rings).
const BLOOM_FS = `
uniform sampler2D colorTexture;
uniform float threshold;
uniform float strength;
uniform vec2 texelSize;
in vec2 v_textureCoordinates;
void main() {
  vec4 src = texture(colorTexture, v_textureCoordinates);
  vec3 glow = vec3(0.0);
  float wsum = 0.0;
  for (int ring = 1; ring <= 2; ring++) {
    float r = float(ring) * 2.2;
    for (int i = 0; i < 8; i++) {
      float a = float(i) * 0.7853982 + float(ring) * 0.3926991;
      vec2 off = vec2(cos(a), sin(a)) * texelSize * r;
      vec3 c = texture(colorTexture, v_textureCoordinates + off).rgb;
      float l = max(max(c.r, c.g), c.b);
      float bright = smoothstep(threshold, threshold + 0.2, l);
      float w = 1.0 / float(ring);
      glow += c * bright * w; wsum += w;
    }
  }
  glow /= max(wsum, 0.0001);
  out_FragColor = vec4(min(src.rgb + glow * strength, vec3(1.0)), src.a);
}
`;

const IMG = {};
function makeSprites() {
  if (IMG.cloud) return;
  // Soft cloud sprite
  {
    const c = document.createElement("canvas"); c.width = 256; c.height = 128;
    const g = c.getContext("2d");
    const blobs = [[70, 74, 48, 34], [112, 58, 56, 40], [158, 68, 50, 34], [196, 80, 36, 24], [128, 84, 70, 28], [42, 86, 30, 20]];
    for (const [x, y, rx, ry] of blobs) {
      const gr = g.createRadialGradient(x, y, 2, x, y, rx);
      gr.addColorStop(0, "rgba(255,255,255,0.85)");
      gr.addColorStop(0.55, "rgba(244,248,255,0.42)");
      gr.addColorStop(1, "rgba(240,246,255,0)");
      g.save(); g.translate(x, y); g.scale(1, ry / rx); g.translate(-x, -y);
      g.fillStyle = gr; g.beginPath(); g.arc(x, y, rx, 0, Math.PI * 2); g.fill(); g.restore();
    }
    IMG.cloud = c.toDataURL("image/png");
  }
  // Smoke puff
  {
    const c = document.createElement("canvas"); c.width = 96; c.height = 96;
    const g = c.getContext("2d");
    const gr = g.createRadialGradient(48, 48, 2, 48, 48, 46);
    gr.addColorStop(0, "rgba(235,235,235,0.75)"); gr.addColorStop(0.6, "rgba(200,200,200,0.32)"); gr.addColorStop(1, "rgba(190,190,190,0)");
    g.fillStyle = gr; g.fillRect(0, 0, 96, 96);
    IMG.smoke = c.toDataURL("image/png");
  }
  // Top-down aircraft silhouette for traffic.
  {
    const c = document.createElement("canvas"); c.width = 64; c.height = 64;
    const g = c.getContext("2d");
    g.translate(32, 32);
    g.fillStyle = "#ffffff";
    g.beginPath();
    g.moveTo(0, -28); g.lineTo(4, -14); g.lineTo(4, -4); g.lineTo(26, 6); g.lineTo(26, 11); g.lineTo(4, 5); g.lineTo(3, 18);
    g.lineTo(12, 24); g.lineTo(12, 27); g.lineTo(1.5, 24); g.lineTo(0, 30); g.lineTo(-1.5, 24); g.lineTo(-12, 27); g.lineTo(-12, 24);
    g.lineTo(-3, 18); g.lineTo(-4, 5); g.lineTo(-26, 11); g.lineTo(-26, 6); g.lineTo(-4, -4); g.lineTo(-4, -14); g.closePath(); g.fill();
    IMG.plane = c.toDataURL("image/png");
  }
}

function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("timeout")), ms);
    promise.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}

export class GlobeEngine {
  constructor(container, { quality = "medium", onEvent = () => {} } = {}) {
    this.container = container;
    this.qualityName = QUALITY_PRESETS[quality] ? quality : "medium";
    this.quality = QUALITY_PRESETS[this.qualityName];
    this.onEvent = onEvent;
    this.mode = "menu";
    this.viewer = null;
    this.airport = null;
    this.airportLayer = null;
    this.lightPoints = null;
    this.towerPos = null;
    this.aircraft = null; this.livery = null; this.customImageUrl = null;
    this.model = null; this.modelToken = 0; this.modelKey = ""; this.requestedKey = ""; this.cgH = 0;
    this._glbCache = new Map();
    this._lastTl = null; this._lastControls = null;
    this.cameraMode = "chase";
    this.orbit = { yaw: 0, pitch: 0.16, dist: 90 };
    this._pointers = new Map();
    this._pinchDist = 0;
    this._trailData = { L: [], R: [] };
    this._trailAccum = 0;
    this._trails = null;
    this._smokeToken = 0;
    this._osmToken = 0;
    this._enrichEnabled = true;
    this.traffic = { enabled: false, source: "off", records: [], ds: null, timer: null, acc: 0, airport: null, fetching: false };
    this._menuDriftLon = -10;
    this._destroyed = false;
    this.weatherFx = { cloudDs: null, night: false, forcedLights: false, preset: "live", weather: null };
    this._perfProbe = null;
    this.clouds = null;
    this._cloudShow = true;
    this._captureCamera = null;
    this._savedFov = null;
    this._tileLoadProgress = 0;
    this._preRender = () => this._onPreRender();
    this._onPointerDown = (e) => this._handlePointerDown(e);
    this._onPointerMove = (e) => this._handlePointerMove(e);
    this._onPointerUp = (e) => this._handlePointerUp(e);
    this._onWheel = (e) => this._handleWheel(e);
  }

  async init() {
    makeSprites();
    // 1. Base imagery: Esri World Imagery (keyless), OSM fallback.
    let baseProvider = null;
    try {
      baseProvider = await withTimeout(Cesium.ArcGisMapServerImageryProvider.fromUrl(ESRI_IMAGERY, { enablePickFeatures: false }), 9000);
    } catch (err) {
      this.onEvent({ type: "status", message: "Satellite imagery unavailable — using OpenStreetMap" });
    }
    if (!baseProvider) {
      try { baseProvider = new Cesium.OpenStreetMapImageryProvider({ url: OSM_TILES, credit: "© OpenStreetMap contributors" }); }
      catch (err) { baseProvider = new Cesium.GridImageryProvider(); }
    }
    // 2. Real elevation: ArcGIS WorldElevation3D (keyless), ellipsoid fallback.
    let terrainProvider = new Cesium.EllipsoidTerrainProvider();
    try {
      terrainProvider = await withTimeout(Cesium.ArcGISTiledElevationTerrainProvider.fromUrl(ESRI_TERRAIN), 9000);
      this.terrainLive = true;
    } catch (err) {
      this.terrainLive = false;
      this.onEvent({ type: "status", message: "Terrain service unavailable — flat ellipsoid in use" });
    }

    const creditDiv = document.createElement("div");
    creditDiv.className = "rmfs-credits";
    this.container.appendChild(creditDiv);

    const q = this.quality;
    const viewer = new Cesium.Viewer(this.container, {
      baseLayer: new Cesium.ImageryLayer(baseProvider),
      terrainProvider,
      animation: false, timeline: false, baseLayerPicker: false, geocoder: false, homeButton: false,
      infoBox: false, sceneModePicker: false, selectionIndicator: false, navigationHelpButton: false,
      fullscreenButton: false, vrButton: false, shouldAnimate: false, creditContainer: creditDiv,
      orderIndependentTranslucency: true,
      contextOptions: { webgl: { antialias: q.antialias, powerPreference: "high-performance", alpha: false, preserveDrawingBuffer: false } },
    });
    this.viewer = viewer;
    const scene = viewer.scene;
    const globe = scene.globe;
    globe.baseColor = Cesium.Color.fromCssColorString("#0c1320");
    globe.enableLighting = true;
    globe.dynamicAtmosphereLighting = true;
    globe.showGroundAtmosphere = true;
    globe.maximumScreenSpaceError = q.sse;
    globe.tileCacheSize = q.tileCache;
    globe.preloadSiblings = false;
    try { globe.fog.enabled = true; scene.fog.enabled = true; scene.fog.density = 0.00045; scene.fog.minimumBrightness = 0.04; } catch { /* older api */ }
    scene.backgroundColor = Cesium.Color.fromCssColorString("#03050a");
    viewer.useBrowserRecommendedResolution = true;
    viewer.resolutionScale = q.resScale;
    scene.screenSpaceCameraController.enableInputs = false;
    scene.screenSpaceCameraController.enableTranslate = false;
    scene.screenSpaceCameraController.enableZoom = false;
    scene.screenSpaceCameraController.enableRotate = false;
    scene.screenSpaceCameraController.enableTilt = false;
    scene.screenSpaceCameraController.enableLook = false;
    scene.postProcessStages.fxaa.enabled = true;
    // Sun shadows on aircraft, airport and terrain (rule L4). Soft PCF; bias via normal offset.
    try {
      viewer.shadowMap.enabled = true;
      viewer.shadowMap.softShadows = true;
      viewer.shadowMap.size = q.shadowSize || 2048;
      viewer.shadowMap.maximumDistance = 1400;
      viewer.shadowMap.darkness = 0.42;
      viewer.shadowMap.normalOffset = true;
    } catch (err) { console.warn("Shadow map unavailable", err); }
    this._initClouds(scene, q);
    this._initPostFx(scene, q);
    viewer.clock.currentTime = Cesium.JulianDate.fromDate(new Date());
    viewer.clock.shouldAnimate = false;

    // Hidden OSM street layer (toggleable in Settings / camera control).
    try {
      this.osmLayer = viewer.imageryLayers.addImageryProvider(new Cesium.OpenStreetMapImageryProvider({ url: OSM_TILES, credit: "© OpenStreetMap contributors" }));
      this.osmLayer.show = false;
    } catch { this.osmLayer = null; }
    this.baseLayer = viewer.imageryLayers.get(0);
    this.traffic.ds = new Cesium.CustomDataSource("rmfs-traffic");
    this.weatherFx.cloudDs = new Cesium.CustomDataSource("rmfs-clouds");
    this.osmDs = new Cesium.CustomDataSource("rmfs-osm");
    viewer.dataSources.add(this.traffic.ds);
    viewer.dataSources.add(this.weatherFx.cloudDs);
    viewer.dataSources.add(this.osmDs);
    this.menuDs = new Cesium.CustomDataSource("rmfs-menu");
    viewer.dataSources.add(this.menuDs);

    globe.tileLoadProgressEvent.addEventListener((n) => { this._tileLoadProgress = n; this.onEvent({ type: "tiles", count: n }); });
    scene.preRender.addEventListener(this._preRender);

    const canvas = scene.canvas;
    canvas.addEventListener("pointerdown", this._onPointerDown, { passive: true });
    canvas.addEventListener("pointermove", this._onPointerMove, { passive: true });
    canvas.addEventListener("pointerup", this._onPointerUp, { passive: true });
    canvas.addEventListener("pointercancel", this._onPointerUp, { passive: true });
    canvas.addEventListener("wheel", this._onWheel, { passive: false });

    // Handle WebGL context loss gracefully.
    canvas.addEventListener("webglcontextlost", (e) => { e.preventDefault(); this.onEvent({ type: "status", message: "Graphics context lost — recovering" }); });
    this.setMenuMode(true);
    return this;
  }

  _onPreRender() {
    if (this._destroyed || !this.viewer) return;
    if (this.mode === "menu") {
      const c = this.viewer.camera;
      if (this._menuDriftLon != null) {
        this._menuDriftLon += 0.0016;
        if (this._menuDriftLon > 60) this._menuDriftLon = -60;
        c.setView({
          destination: Cesium.Cartesian3.fromDegrees(this._menuDriftLon, 24, 21_500_000),
          orientation: { heading: 0, pitch: -Cesium.Math.PI_OVER_TWO, roll: 0 },
        });
      }
    }
  }

  /* --------------------------- menu mode --------------------------- */
  setMenuMode(active, featured = []) {
    this.mode = active ? "menu" : "flight";
    if (!this.viewer) return;
    this.menuDs.entities.removeAll();
    if (active) {
      this.viewer.clock.currentTime = Cesium.JulianDate.fromDate(timeForPreset("dusk", 10));
      this._menuDriftLon = -22;
      for (const a of featured) {
        this.menuDs.entities.add({
          position: Cesium.Cartesian3.fromDegrees(a.lon, a.lat, 4000),
          point: { pixelSize: 7, color: Cesium.Color.fromCssColorString("#4cc4ff"), outlineColor: Cesium.Color.WHITE.withAlpha(0.85), outlineWidth: 2 },
          label: {
            text: `${a.icao}  ${a.city || a.name}`,
            font: '600 13px "Inter", system-ui, sans-serif',
            fillColor: Cesium.Color.WHITE, outlineColor: Cesium.Color.fromCssColorString("#04101c"), outlineWidth: 3,
            style: Cesium.LabelStyle.FILL_AND_OUTLINE, pixelOffset: new Cesium.Cartesian2(0, -20),
            distanceDisplayCondition: new Cesium.DistanceDisplayCondition(0, 12_000_000),
            disableDepthTestDistance: Number.POSITIVE_INFINITY,
          },
        });
      }
    }
  }

  setMapStyle(style) {
    if (!this.viewer) return;
    const street = style === "street";
    if (this.baseLayer) this.baseLayer.show = !street;
    if (this.osmLayer) this.osmLayer.show = street;
    this.viewer.scene.globe.baseColor = Cesium.Color.fromCssColorString(street ? "#101820" : "#0c1320");
  }

  setResolutionQuality(name) {
    if (!QUALITY_PRESETS[name] || !this.viewer) return;
    this.qualityName = name; this.quality = QUALITY_PRESETS[name];
    this.viewer.resolutionScale = this.quality.resScale;
    this.viewer.scene.globe.maximumScreenSpaceError = this.quality.sse;
    this.viewer.scene.globe.tileCacheSize = this.quality.tileCache;
    try { if (this.viewer.shadowMap && !this._warmup?.on) this.viewer.shadowMap.size = this.quality.shadowSize || 2048; } catch { /* optional */ }
    this.setPostFxQuality(name);
    this._applyLodBias();
  }
  _applyLodBias() { /* reserved for per-preset tuning */ }

  /** Raymarched cloud layers (cumulus / stratus from the weather object); added before tone mapping. */
  _initClouds(scene) {
    if (this.clouds || !scene || !scene.postProcessStages) return;
    try {
      const cp = new CloudPass();
      cp.install(scene);
      cp.attach({
        sunDir: () => this.viewer?.scene?.context?.uniformState?.sunDirectionWC || new Cesium.Cartesian3(0, 0, 1),
        sunColor: () => {
          const l = this.viewer?.scene?.light;
          const k = l && typeof l.intensity === "number" ? Math.min(1, Math.max(0, l.intensity / 2)) : 1;
          return l ? new Cesium.Cartesian3(l.color.red * k, l.color.green * k, l.color.blue * k) : new Cesium.Cartesian3(k, k, k);
        },
        origin: () => {
          const p = this.viewer?.camera?.positionWC;
          if (!p) return Cesium.Cartesian3.ZERO;
          return new Cesium.Cartesian3(Math.round(p.x / 4000) * 4000, Math.round(p.y / 4000) * 4000, Math.round(p.z / 4000) * 4000);
        },
        // Radius of the WGS84 ellipsoid right under the camera, in metres from the earth centre.
        rRef: () => {
          const cam = this.viewer?.camera, p = cam?.positionWC, h = cam?.positionCartographic?.height;
          if (!p || h == null) return 6371000;
          return Math.hypot(p.x, p.y, p.z) - h;
        },
      });
      cp.setQuality(this.qualityName, !!this.quality.fx);
      cp.setVisible(this._cloudShow);
      this.clouds = cp;
    } catch (err) { console.warn("Cloud pass unavailable", err); this.clouds = null; }
  }

  /** Build the tone-mapping + bloom post-process chain (enabled on Medium and above). */
  _initPostFx(scene, q) {
    if (this._acesStage || !scene || !scene.postProcessStages) return;
    try {
      this._acesStage = scene.postProcessStages.add(new Cesium.PostProcessStage({
        name: "rmfs_aces", fragmentShader: ACES_TONEMAP_FS,
        uniforms: { exposure: 0.92, saturation: 1.04 }, enabled: !!q.fx,
      }));
      this._bloomStage = scene.postProcessStages.add(new Cesium.PostProcessStage({
        name: "rmfs_bloom", fragmentShader: BLOOM_FS,
        uniforms: {
          threshold: 0.84, strength: 0.5,
          texelSize: () => new Cesium.Cartesian2(1 / Math.max(1, scene.drawingBufferWidth), 1 / Math.max(1, scene.drawingBufferHeight)),
        },
        enabled: !!q.fx,
      }));
    } catch (err) { console.warn("Post-processing unavailable", err); this._acesStage = null; this._bloomStage = null; }
  }

  setPostFxQuality(name) {
    const fx = !!QUALITY_PRESETS[name]?.fx;
    if (this._acesStage) this._acesStage.enabled = fx;
    if (this._bloomStage) this._bloomStage.enabled = fx;
    if (this.clouds) this.clouds.setQuality(name, fx);
  }

  /** Sun azimuth (deg clockwise from north) and elevation (deg) as Cesium lights the current scene. */
  sunLocalAngles(date, latDeg, lonDeg) {
    try {
      const d = Cesium.Cartesian3.clone(this.viewer.scene.context.uniformState.sunDirectionWC, new Cesium.Cartesian3());
      Cesium.Cartesian3.normalize(d, d);
      const enu = Cesium.Transforms.eastNorthUpToFixedFrame(Cesium.Cartesian3.fromDegrees(lonDeg, latDeg));
      const col = (i) => Cesium.Matrix4.getColumn(enu, i, new Cesium.Cartesian4());
      const dot = (c) => d.x * c.x + d.y * c.y + d.z * c.z;
      const east = dot(col(0)), north = dot(col(1)), up = dot(col(2));
      const len = Math.hypot(east, north, up);
      if (!(len > 0)) return null;
      const elevationDeg = Math.asin(Math.max(-1, Math.min(1, up / len))) * 180 / Math.PI;
      let azimuthDeg = Math.atan2(east, north) * 180 / Math.PI;
      if (azimuthDeg < 0) azimuthDeg += 360;
      return { azimuthDeg, elevationDeg };
    } catch { return null; }
  }

  /* --------------------------- airport rendering --------------------------- */
  async loadAirport(airport, { enrich = true } = {}) {
    if (!this.viewer) return;
    this.airport = airport;
    // Remove old overlay + lights.
    if (this.airportLayer) { this.viewer.imageryLayers.remove(this.airportLayer, true); this.airportLayer = null; }
    if (this.lightPoints) { this.viewer.scene.primitives.remove(this.lightPoints); this.lightPoints = null; }
    try {
      const ov = buildAirportOverlay(airport);
      if (ov) {
        const provider = new Cesium.SingleTileImageryProvider({
          url: ov.dataUrl, rectangle: Cesium.Rectangle.fromDegrees(ov.west, ov.south, ov.east, ov.north),
          tileWidth: ov.width, tileHeight: ov.height, credit: "",
        });
        this.airportLayer = this.viewer.imageryLayers.addImageryProvider(provider);
        this.airportLayer.alpha = 0.97;
        this.airportLayer.show = true;
      }
    } catch (err) { console.warn("Airport overlay failed", err); }
    // Runway, PAPI, approach and edge lights from real geometry.
    try {
      const lights = buildRunwayLights(airport);
      const coll = new Cesium.PointPrimitiveCollection();
      const elev = airport.elevFt ? airport.elevFt * 0.3048 : 0;
      const litNow = !!(this.weatherFx.night || this.weatherFx.forcedLights);
      for (const l of lights) {
        const pos = Cesium.Cartesian3.fromDegrees(l.lon, l.lat, elev + (l.kind === "papi" ? 4 : 2));
        const size = l.size * (this.qualityName === "low" ? 0.8 : 1);
        // Soft halo behind the core so runway and PAPI lights glow gently at night.
        coll.add({
          position: pos,
          color: new Cesium.Color(l.color[0], l.color[1], l.color[2], Math.min(1, l.color[3] * 0.24)),
          pixelSize: size * (l.kind === "papi" ? 2.2 : 2.4),
          show: litNow,
        });
        coll.add({
          position: pos,
          color: new Cesium.Color(l.color[0], l.color[1], l.color[2], l.color[3]),
          pixelSize: size,
          show: litNow,
        });
      }
      coll.show = this.weatherFx.night || this.weatherFx.forcedLights;
      this.viewer.scene.primitives.add(coll);
      this.lightPoints = coll;
    } catch (err) { console.warn("Runway lights failed", err); }
    // Tower / flyby reference position.
    const rws = airport.runways || [];
    const r0 = rws[0];
    if (r0) {
      const midLat = (r0.le.lat + r0.he.lat) / 2, midLon = (r0.le.lon + r0.he.lon) / 2;
      const t = destinationPoint(midLat, midLon, (r0.le.heading ?? 0) - 90, 260);
      const elev = (r0.le.elevFt ?? airport.elevFt ?? 0) * 0.3048;
      this.towerPos = Cesium.Cartesian3.fromDegrees(t.lon, t.lat, elev + 42);
    }
    // Live OpenStreetMap 3D buildings / aprons / taxiways via Overpass.
    this.osmDs.entities.removeAll();
    const token = ++this._osmToken;
    if (enrich && this._enrichEnabled) this._enrichAirport(airport, token).catch(() => {});
  }

  setOsmEnrichment(enabled) { this._enrichEnabled = !!enabled; }

  async _enrichAirport(airport, token) {
    const lat = airport.lat, lon = airport.lon;
    const query = `[out:json][timeout:10];(way["building"](around:1700,${lat},${lon});way["aeroway"="apron"](around:1700,${lat},${lon});way["aeroway"="taxiway"](around:1700,${lat},${lon}););out body;>;out skel qt;`;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 12000);
    try {
      const res = await fetch(OVERPASS, { method: "POST", signal: ctrl.signal, headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: "data=" + encodeURIComponent(query) });
      clearTimeout(timer);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (token !== this._osmToken || this.mode !== "flight") return;
      const nodes = new Map();
      for (const el of data.elements || []) if (el.type === "node") nodes.set(el.id, [el.lon, el.lat]);
      const base = (airport.elevFt ?? 0) * 0.3048;
      let buildings = 0, paved = 0;
      for (const el of data.elements || []) {
        if (el.type !== "way" || !el.nodes || el.nodes.length < 3) continue;
        const tags = el.tags || {};
        const coords = [];
        for (const id of el.nodes) { const p = nodes.get(id); if (p) coords.push(p[0], p[1]); }
        if (coords.length < 6) continue;
        if (tags.building) {
          if (buildings >= this.quality.trafficLimit * 5 || buildings >= 140) continue;
          let h = parseFloat(tags.height);
          if (!Number.isFinite(h)) {
            const lv = parseFloat(tags["building:levels"]);
            h = Number.isFinite(lv) ? lv * 3.2 : 9;
          }
          h = clamp(h, 4, 160);
          buildings++;
          try {
            this.osmDs.entities.add({
              polygon: {
                hierarchy: Cesium.Cartesian3.fromDegreesArray(coords),
                height: base + 0.4, extrudedHeight: base + 0.4 + h,
                material: Cesium.Color.fromCssColorString(tags.building === "hangar" ? "#7c8896" : "#8d99a8").withAlpha(0.86),
                outline: true, outlineColor: Cesium.Color.fromCssColorString("#4d5765").withAlpha(0.8),
              },
            });
          } catch { /* skip bad polygon */ }
        } else if (tags.aeroway === "apron") {
          if (paved >= 24) continue; paved++;
          try {
            this.osmDs.entities.add({
              polygon: {
                hierarchy: Cesium.Cartesian3.fromDegreesArray(coords),
                material: Cesium.Color.fromCssColorString("#59606a").withAlpha(0.62),
                classificationType: Cesium.ClassificationType.TERRAIN,
              },
            });
          } catch { /* skip */ }
        } else if (tags.aeroway === "taxiway") {
          if (paved >= 60) continue; paved++;
          try {
            this.osmDs.entities.add({
              polyline: {
                positions: Cesium.Cartesian3.fromDegreesArray(coords), width: Number(tags.width) || 15,
                material: Cesium.Color.fromCssColorString("#565d66").withAlpha(0.7), clampToGround: true,
              },
            });
          } catch { /* skip */ }
        }
      }
      this.onEvent({ type: "osm", count: buildings + paved });
    } catch (err) {
      clearTimeout(timer);
      // Overpass is a best-effort enrichment; the sim stays fully playable offline.
    }
  }

  /* --------------------------- weather, time & clouds --------------------------- */
  setTimeOfDay({ preset = "live", weather = null, lon = 0, forceLights = false, date = null } = {}) {
    if (!this.viewer) return;
    const when = date ? new Date(date) : timeForPreset(preset, lon);
    this.viewer.clock.currentTime = Cesium.JulianDate.fromDate(when);
    const phase = preset === "live" || date ? lightingPhase(when, lon) : preset;
    const night = phase === "night" || phase === "dusk" || preset === "night" || preset === "dusk";
    this.weatherFx.night = night;
    this.weatherFx.preset = preset;
    this.weatherFx.forcedLights = !!forceLights;
    this.weatherFx.weather = weather;
    this._updateSunLight(when);
    this._applyWeatherLook(weather, night, forceLights);
    this._refreshLights();
  }

  /**
   * Sun light follows the real sun elevation (NOAA): dim to a dark blue night below the
   * horizon and warm toward amber near it. Cesium's SunLight otherwise keeps intensity 2
   * below the horizon, which leaves the terrain far too bright at night.
   */
  _updateSunLight(when) {
    const light = this.viewer?.scene?.light;
    if (!light || typeof light.intensity !== "number") return;
    try {
      const lat = this.airport?.lat ?? 47.26, lon = this.airport?.lon ?? 11.34;
      const sp = solarPosition(when, lat, lon);
      const el = sp ? sp.elevationDeg : (this.weatherFx.night ? -10 : 30);
      const dayK = Cesium.Math.clamp((el + 6) / 10, 0, 1);
      light.intensity = 0.10 + 1.90 * dayK;
      const warm = Cesium.Math.clamp(1 - Math.max(0, el) / 16, 0, 1);
      light.color = new Cesium.Color(1.0, 1.0 - 0.30 * warm * warm, 1.0 - 0.52 * warm * warm, 1.0);
    } catch { /* keep the Cesium default light */ }
  }

  updateClock(date, lon = 0, weather = null, forceLights = false, preset = "live") {
    if (!this.viewer) return;
    this.viewer.clock.currentTime = Cesium.JulianDate.fromDate(date);
    this._updateSunLight(date);
    if (preset === "live") {
      const night = lightingPhase(date, lon) === "night";
      if (night !== this.weatherFx.night) {
        this.weatherFx.night = night;
        this._applyWeatherLook(weather, night, forceLights);
        this._refreshLights();
      }
    }
  }

  _refreshLights() {
    const show = this.weatherFx.night || this.weatherFx.forcedLights || (this.weatherFx.weather && this.weatherFx.weather.visibilityKm < 4);
    if (this.lightPoints) {
      this.lightPoints.show = !!show;
      for (let i = 0; i < this.lightPoints.length; i++) this.lightPoints.get(i).show = !!show;
    }
  }

  _applyWeatherLook(weather, night, forceLights) {
    if (!this.viewer) return;
    const scene = this.viewer.scene;
    const vis = weather?.visibilityKm ?? 20;
    const cover = weather?.cloudCoverPct ?? 20;
    const precip = weather?.precip ?? 0;
    const dens = clamp(0.00022 + (Math.max(0, 12 - vis) / 12) * 0.0022 + precip * 0.0009, 0.00016, 0.0032);
    scene.fog.density = dens;
    // Aerial perspective: distant ridges fade into blue-grey haze; the horizon stays soft.
    scene.fog.minimumBrightness = night ? 0.035 : 0.06;
    try { scene.fog.screenSpaceErrorFactor = 2.5; } catch { /* older api */ }
    try {
      // Physically lit sky: deep blue zenith, slightly cooler/darker in rain; dark blue (not black) at night.
      scene.skyAtmosphere.hueShift = night ? -0.04 : -0.03;
      scene.skyAtmosphere.saturationShift = night ? 0.06 : cover > 85 ? -0.12 : -0.03;
      scene.skyAtmosphere.brightnessShift = night ? 0.05 : cover > 85 ? -0.07 : 0.0;
      scene.backgroundColor = Cesium.Color.fromCssColorString(night ? "#060c1a" : cover > 85 ? "#1a222c" : "#05080d");
    } catch { /* optional */ }
  }

  setWeatherClouds(weather, lat, lon, elevM) {
    // Pass-1 item 2: sprite billboards are gone; the raymarched CloudPass draws the layers.
    this._applyCloudWeather(weather, elevM || 0);
  }

  spawnTouchdownSmoke(tl) {
    if (!this.viewer || !tl) return;
    const ds = this.weatherFx.cloudDs;
    if (!ds) return;
    const token = ++this._smokeToken;
    const col = new Cesium.Color(0.86, 0.86, 0.86, 0.55);
    const wing = this._localWorld(tl);
    const created = [];
    for (let i = 0; i < 8; i++) {
      const side = i % 2 ? 1 : -1;
      const off = side * (2.5 + (i >> 1) * 0.8);
      const pos = Cesium.Cartesian3.add(wing.ground, Cesium.Cartesian3.multiplyByScalar(wing.R, off, new Cesium.Cartesian3()), new Cesium.Cartesian3());
      const ent = ds.entities.add({
        position: pos,
        billboard: { image: IMG.smoke, width: 9 + i * 2, height: 6 + i * 1.2, sizeInMeters: true, color: col.clone(), alignedAxis: Cesium.Cartesian3.UNIT_Z, disableDepthTestDistance: Number.POSITIVE_INFINITY },
      });
      created.push(ent);
    }
    setTimeout(() => {
      if (token !== this._smokeToken) return;
      for (const e of created) { try { ds.entities.remove(e); } catch { /* already gone */ } }
    }, 620);
  }

  /* --------------------------- aircraft model --------------------------- */
  async prepareAircraft({ aircraft, livery, customImageUrl = null, controls = null }) {
    this.aircraft = aircraft; this.livery = livery; this.customImageUrl = customImageUrl || null;
    this._glbCache.clear(); this.modelKey = ""; this.requestedKey = "";
    const cfg = this._configFromControls(controls, true);
    await this._swapModel(cfg, true);
  }

  _configFromControls(controls, onGround = false) {
    const c = controls || {};
    const gearDown = c.gearDown !== undefined ? !!c.gearDown : true;
    return {
      gearDown: gearDown || !!onGround,
      flaps: clamp(Math.round(c.flapsIndex || 0), 0, (this.aircraft?.flapSettings.length || 1) - 1),
      spoilers: (c.spoilers || 0) > 0.04 ? 1 : 0,
      spoilersArmed: false,
    };
  }

  async _swapModel(cfg, force = false) {
    if (!this.aircraft || !this.livery || !this.viewer) return;
    const ac = this.aircraft, liv = this.livery;
    const key = glbCacheKey(ac.id, liv.id, { gearDown: cfg.gearDown, flaps: cfg.flaps, spoilers: cfg.spoilers ? 1 : 0 }) + "|" + (this.customImageUrl ? this.customImageUrl.length + ":" + this.customImageUrl.slice(-24) : "");
    if (!force && (key === this.modelKey || key === this.requestedKey)) return;
    this.requestedKey = key;
    const token = ++this.modelToken;
    let entry = this._glbCache.get(key);
    if (!entry) {
      try {
        entry = await buildAircraftGLB({
          aircraft: ac, livery: liv, customImageUrl: this.customImageUrl,
          config: { gearDown: cfg.gearDown, flaps: cfg.flaps, spoilers: cfg.spoilers ? 1 : 0 },
        });
      } catch (err) {
        console.error("Aircraft GLB build failed", err);
        return;
      }
      this._glbCache.set(key, entry);
      if (this._glbCache.size > 10) this._glbCache.delete(this._glbCache.keys().next().value);
    }
    if (token !== this.modelToken) return;
    let model;
    try {
      model = await Cesium.Model.fromGltfAsync({
        gltf: entry.glb, upAxis: Cesium.Axis.Y, forwardAxis: Cesium.Axis.X,
        modelMatrix: Cesium.Matrix4.clone(Cesium.Matrix4.IDENTITY), scale: 1.0,
        // Cast only: the pass-1 low-poly GLB has inconsistent normals, so receiving its own shadow map darkens the whole airframe. Item 3's rebuilt model restores ENABLED.
        shadows: Cesium.ShadowMode.CAST_ONLY, allowPicking: false,
        releaseGltfJson: true,
      });
    } catch (err) {
      console.error("Cesium model load failed", err);
      return;
    }
    if (token !== this.modelToken || !this.viewer) {
      try { this.viewer?.scene.primitives.remove(model); } catch { /* ignore */ }
      return;
    }
    if (this.model) { try { this.viewer.scene.primitives.remove(this.model); } catch { /* ignore */ } }
    this.cgH = entry.cgH;
    this.model = model;
    this.modelKey = key;
    this._modelCfg = cfg;
    this.viewer.scene.primitives.add(model);
    if (this._lastTl) this.updateAircraft(this._lastTl, this._lastControls || {}, 0);
  }

  updateAircraft(tl, controls, dt = 0.016, onGround = null) {
    if (!this.viewer) return;
    this._lastTl = tl; this._lastControls = controls;
    const ground = onGround != null ? onGround : !!tl.onGround;
    if (this.aircraft && this.livery) {
      const cfg = this._configFromControls(controls, ground);
      if (!this.modelKey) {
        // Model not ready yet; request only if nothing is in flight.
        if (!this.requestedKey) this._swapModel(cfg, true);
      } else {
        const cfgKey = JSON.stringify([cfg.gearDown, cfg.flaps, cfg.spoilers]);
        if (!this._lastCfgKey || cfgKey !== this._lastCfgKey) {
          this._lastCfgKey = cfgKey;
          if (cfgKey !== JSON.stringify([this._modelCfg?.gearDown, this._modelCfg?.flaps, this._modelCfg?.spoilers])) this._swapModel(cfg, false);
        }
      }
    }
    const w = this._localWorld(tl);
    if (this.model) this.model.modelMatrix = w.modelMatrix;
    this._updateTrail(tl, dt, w);
    this._lastWorld = w;
  }

  /** Compute aircraft local/world axes and the Cesium model matrix. */
  _localWorld(tl) {
    const h = toRad(tl.headingDeg || 0), p = toRad(tl.pitchDeg || 0), r = toRad(tl.rollDeg || 0);
    const sh = Math.sin(h), ch = Math.cos(h), sp = Math.sin(p), cp = Math.cos(p), sr = Math.sin(r), cr = Math.cos(r);
    // ENU components: x=east, y=north, z=up.
    const F0 = [sh, ch, 0], R0 = [ch, -sh, 0], U0 = [0, 0, 1];
    const F = [F0[0] * cp + U0[0] * sp, F0[1] * cp + U0[1] * sp, F0[2] * cp + U0[2] * sp];
    const U1 = [U0[0] * cp - F0[0] * sp, U0[1] * cp - F0[1] * sp, U0[2] * cp - F0[2] * sp];
    // Positive roll = right wing down.
    const R = [R0[0] * cr - U1[0] * sr, R0[1] * cr - U1[1] * sr, R0[2] * cr - U1[2] * sr];
    const U = [U1[0] * cr + R0[0] * sr, U1[1] * cr + R0[1] * sr, U1[2] * cr + R0[2] * sr];
    const ground = Cesium.Cartesian3.fromDegrees(tl.lon, tl.lat, tl.altM);
    const enu = Cesium.Transforms.eastNorthUpToFixedFrame(ground);
    const v3 = (a) => new Cesium.Cartesian3(a[0], a[1], a[2]);
    const Fw = Cesium.Matrix4.multiplyByPointAsVector(enu, v3(F), new Cesium.Cartesian3());
    const Rw = Cesium.Matrix4.multiplyByPointAsVector(enu, v3(R), new Cesium.Cartesian3());
    const Uw = Cesium.Matrix4.multiplyByPointAsVector(enu, v3(U), new Cesium.Cartesian3());
    const cg = Cesium.Cartesian3.add(ground, Cesium.Cartesian3.multiplyByScalar(Uw, this.cgH, new Cesium.Cartesian3()), new Cesium.Cartesian3());
    const local = Cesium.Matrix4.fromArray([
      F[0], F[1], F[2], 0,
      -R[0], -R[1], -R[2], 0,
      U[0], U[1], U[2], 0,
      0, 0, 0, 1,
    ]);
    const modelMatrix = Cesium.Matrix4.multiply(enu, local, new Cesium.Matrix4());
    Cesium.Matrix4.setTranslation(modelMatrix, cg, modelMatrix);
    return { F, R, U, Fw, Rw, Uw, ground, cg, enu, modelMatrix };
  }

  _updateTrail(tl, dt, w) {
    if (!this.viewer || !w) return;
    if (!this._trails) {
      const mk = (id) => this.viewer.entities.add({
        id, show: false,
        polyline: {
          positions: new Cesium.CallbackProperty(() => (id === "rmfs-trail-L" ? this._trailData.L : this._trailData.R).slice(), false),
          width: 3.0, material: new Cesium.Color(1, 1, 1, 0.34), arcType: Cesium.ArcType.NONE,
        },
      });
      this._trails = [mk("rmfs-trail-L"), mk("rmfs-trail-R")];
    }
    const ac = this.aircraft;
    const high = ac && tl.altFt > 26500 && (tl.n1?.[0] || 0) > 0.35 && tl.iasKt > 160 && !tl.onGround;
    this._trailAccum += dt;
    if (this._trailAccum < 0.22) return;
    this._trailAccum = 0;
    const { Fw, Rw, Uw, cg } = w;
    if (high) {
      const L = ac.lengthM, R = ac.fuselageDiameterM / 2, half = ac.wingspanM / 2;
      for (const [key, sign] of [["L", -1], ["R", 1]]) {
        const x = L * 0.035 - Math.tan(30 * Math.PI / 180) * (half * 0.62) - L * 0.02;
        const pos = Cesium.Cartesian3.clone(cg, new Cesium.Cartesian3());
        Cesium.Cartesian3.add(pos, Cesium.Cartesian3.multiplyByScalar(Fw, x, new Cesium.Cartesian3()), pos);
        Cesium.Cartesian3.add(pos, Cesium.Cartesian3.multiplyByScalar(Rw, sign * half * 0.94, new Cesium.Cartesian3()), pos);
        Cesium.Cartesian3.add(pos, Cesium.Cartesian3.multiplyByScalar(Uw, R * 0.9, new Cesium.Cartesian3()), pos);
        const arr = this._trailData[key];
        arr.push(pos);
        if (arr.length > 22) arr.shift();
      }
      if (this._trails) for (const e of this._trails) e.show = true;
    } else {
      for (const key of ["L", "R"]) if (this._trailData[key].length) this._trailData[key].splice(0, Math.min(2, this._trailData[key].length));
      if (this._trails && !this._trailData.L.length && !this._trailData.R.length) for (const e of this._trails) e.show = false;
    }
  }

  clearTrails() {
    this._trailData = { L: [], R: [] };
    if (this._trails) for (const e of this._trails) e.show = false;
  }

  /* --------------------------- cameras --------------------------- */
  setCameraMode(mode) {
    this.cameraMode = mode;
    const ac = this.aircraft;
    const L = ac?.lengthM || 60;
    this.orbit = mode === "drone"
      ? { yaw: 0.8, pitch: 0.32, dist: L * 1.9 }
      : { yaw: 0, pitch: 0.16, dist: L * 1.65 };
    if (this.viewer) this._setFov(mode === "cockpit" ? 72 : mode === "wing-left" || mode === "wing-right" ? 64 : 52);
    this.onEvent({ type: "camera", mode });
  }
  _setFov(deg) {
    try { this.viewer.camera.frustum.fov = Cesium.Math.toRadians(deg); } catch { /* ortho */ }
  }

  _handlePointerDown(e) {
    if (this.mode !== "flight" || !this.viewer) return;
    if (this.cameraMode !== "chase" && this.cameraMode !== "drone") return;
    this._pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (this._pointers.size === 2) {
      const pts = [...this._pointers.values()];
      this._pinchDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
    }
    try { this.viewer.scene.canvas.setPointerCapture?.(e.pointerId); } catch { /* ignore */ }
  }
  _handlePointerMove(e) {
    if (!this._pointers.has(e.pointerId)) return;
    const prev = this._pointers.get(e.pointerId);
    const dx = e.clientX - prev.x, dy = e.clientY - prev.y;
    this._pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (this._pointers.size === 2) {
      const pts = [...this._pointers.values()];
      const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      if (this._pinchDist > 0) this.orbit.dist = clamp(this.orbit.dist * (this._pinchDist / Math.max(1, dist)), 12, 900);
      this._pinchDist = dist;
      return;
    }
    this.orbit.yaw += dx * 0.006;
    this.orbit.pitch = clamp(this.orbit.pitch + dy * 0.004, -0.35, 1.25);
  }
  _handlePointerUp(e) {
    this._pointers.delete(e.pointerId);
    if (this._pointers.size < 2) this._pinchDist = 0;
  }
  _handleWheel(e) {
    if (this.mode !== "flight") return;
    if (this.cameraMode !== "chase" && this.cameraMode !== "drone") return;
    e.preventDefault();
    this.orbit.dist = clamp(this.orbit.dist * Math.exp(e.deltaY * 0.0012), 12, 900);
  }

  updateCamera(tl, dt = 0.016) {
    if (!this.viewer || this.mode !== "flight" || tl.latched) return;
    const w = this._lastWorld && this._lastTl === tl ? this._lastWorld : this._localWorld(tl);
    this._lastWorld = w;
    const { Fw, Rw, Uw, cg, ground } = w;
    const ac = this.aircraft;
    const L = ac?.lengthM || 60, R = ac?.fuselageDiameterM / 2 || 3, H = ac?.heightM || 15, half = ac?.wingspanM / 2 || 30;
    const cam = this.viewer.camera;
    const vec = (f, r, u) => {
      const v = new Cesium.Cartesian3();
      Cesium.Cartesian3.add(v, Cesium.Cartesian3.multiplyByScalar(Fw, f, new Cesium.Cartesian3()), v);
      Cesium.Cartesian3.add(v, Cesium.Cartesian3.multiplyByScalar(Rw, r, new Cesium.Cartesian3()), v);
      Cesium.Cartesian3.add(v, Cesium.Cartesian3.multiplyByScalar(Uw, u, new Cesium.Cartesian3()), v);
      return v;
    };
    const pt = (f, r, u) => Cesium.Cartesian3.add(cg, vec(f, r, u), new Cesium.Cartesian3());
    if (this._captureCamera) {
      const c = this._captureCamera;
      cam.setView({
        destination: Cesium.Cartesian3.fromDegrees(c.lon, c.lat, c.altM),
        orientation: { heading: Cesium.Math.toRadians(c.headingDeg || 0), pitch: Cesium.Math.toRadians(c.pitchDeg || 0), roll: Cesium.Math.toRadians(c.rollDeg || 0) },
      });
      if (c.fovDeg && cam.frustum && "fov" in cam.frustum) cam.frustum.fov = Cesium.Math.toRadians(c.fovDeg);
      return;
    }
    const mode = this.cameraMode;
    if (mode === "cockpit") {
      // Nose camera: just ahead of the radome so the fuselage shell never blocks the view.
      const pos = pt(L * 0.5 + 0.7, 0, R * 0.08 + 1.05);
      cam.setView({
        destination: pos,
        orientation: {
          heading: Cesium.Math.toRadians(tl.headingDeg || 0),
          pitch: Cesium.Math.toRadians((tl.pitchDeg || 0) - 2.2),
          roll: Cesium.Math.toRadians(-(tl.rollDeg || 0)),
        },
      });
      return;
    }
    if (mode === "wing-left" || mode === "wing-right") {
      const s = mode === "wing-left" ? -1 : 1;
      const pos = pt(-L * 0.015, s * half * 0.30, R * 1.05);
      const target = pt(L * 0.14, s * half * 0.62, R * 0.15);
      cam.setView({ destination: pos, orientation: { direction: Cesium.Cartesian3.normalize(Cesium.Cartesian3.subtract(target, pos, new Cesium.Cartesian3()), new Cesium.Cartesian3()), up: Uw } });
      return;
    }
    if (mode === "chase" || mode === "drone") {
      const o = this.orbit;
      let yaw = o.yaw, pitch = o.pitch;
      if (mode === "drone") yaw += performance.now() * 0.00007;
      const cp = Math.cos(pitch), sp = Math.sin(pitch);
      const target = pt(L * 0.03, 0, R * 0.25);
      const pos = pt(-cp * Math.cos(yaw) * o.dist, cp * Math.sin(yaw) * o.dist, sp * o.dist + R * 0.25);
      if (mode === "drone") o.yaw += dt * 0.04;
      cam.setView({ destination: pos, orientation: { direction: Cesium.Cartesian3.normalize(Cesium.Cartesian3.subtract(target, pos, new Cesium.Cartesian3()), new Cesium.Cartesian3()), up: Uw } });
      return;
    }
    if (mode === "tower") {
      const pos = this.towerPos || Cesium.Cartesian3.add(ground, vec(-L * 0.3, half * 0.9, 38), new Cesium.Cartesian3());
      const target = pt(L * 0.04, 0, 0);
      const worldUp = Cesium.Ellipsoid.WGS84.geodeticSurfaceNormal(target, new Cesium.Cartesian3());
      cam.setView({ destination: pos, orientation: { direction: Cesium.Cartesian3.normalize(Cesium.Cartesian3.subtract(target, pos, new Cesium.Cartesian3()), new Cesium.Cartesian3()), up: worldUp } });
      return;
    }
    if (mode === "flyby") {
      const now = performance.now();
      if (!this._flybyPos || !this._flybyTime || now - this._flybyTime > 9000) {
        this._flybyTime = now;
        const side = Math.random() > 0.5 ? 1 : -1;
        const ahead = clamp(tl.gsKt * 10, 550, 1900);
        const altOff = Math.max(18, Math.min(160, tl.aglFt * 0.3048 * 0.5 + 25));
        this._flybyPos = pt(ahead, side * (120 + Math.random() * 160), altOff);
        if (tl.onGround || tl.aglFt < 60) this._flybyPos = pt(ahead * 0.7, side * 150, 22);
      }
      const pos = this._flybyPos;
      const target = pt(L * 0.02, 0, R * 0.3);
      const worldUp = Cesium.Ellipsoid.WGS84.geodeticSurfaceNormal(target, new Cesium.Cartesian3());
      cam.setView({ destination: pos, orientation: { direction: Cesium.Cartesian3.normalize(Cesium.Cartesian3.subtract(target, pos, new Cesium.Cartesian3()), new Cesium.Cartesian3()), up: worldUp } });
      return;
    }
    // Fallback: chase.
    const pos = pt(-L * 1.6, 0, R * 2.2);
    const target = pt(0, 0, R * 0.3);
    cam.setView({ destination: pos, orientation: { direction: Cesium.Cartesian3.normalize(Cesium.Cartesian3.subtract(target, pos, new Cesium.Cartesian3()), new Cesium.Cartesian3()), up: Uw } });
  }

  /* --------------------------- capture & performance probes --------------------------- */
  /** Fixed camera for scripted evidence captures; cleared by clearCaptureCamera(). */
  setCaptureCamera(cam) {
    if (!this.viewer) return;
    if (this._savedFov == null && this.viewer.camera.frustum && "fov" in this.viewer.camera.frustum) this._savedFov = this.viewer.camera.frustum.fov;
    this._captureCamera = { lat: cam.lat, lon: cam.lon, altM: cam.altM, headingDeg: cam.headingDeg || 0, pitchDeg: cam.pitchDeg || 0, rollDeg: cam.rollDeg || 0, fovDeg: cam.fovDeg || 60 };
  }
  clearCaptureCamera() {
    this._captureCamera = null;
    if (this.viewer && this._savedFov != null && this.viewer.camera.frustum && "fov" in this.viewer.camera.frustum) {
      this.viewer.camera.frustum.fov = this._savedFov;
      this._savedFov = null;
    }
  }

  /**
   * Scripted-capture helper: load the same tile set at a lower render scale so slow
   * software renderers (headless CI) can finish streaming, then restore the real scale.
   */
  setTileWarmup(on) {
    if (!this.viewer) return;
    if (!this._warmup) this._warmup = { on: false, res: 1, sse: 1.5 };
    const w = this._warmup, scene = this.viewer.scene;
    if (on && !w.on) {
      w.on = true;
      w.res = this.viewer.resolutionScale || 1;
      w.sse = scene.globe.maximumScreenSpaceError || 1.5;
      const scale = 0.3;
      this.viewer.resolutionScale = Math.max(0.1, w.res * scale);
      // Coarser set first (fast frames fill the ground), refined at full quality after warmup.
      scene.globe.maximumScreenSpaceError = (w.sse / scale) * 1.8;
    } else if (!on && w.on) {
      w.on = false;
      this.viewer.resolutionScale = w.res;
      scene.globe.maximumScreenSpaceError = w.sse;
    }
  }

  /** Current rendered terrain height (metres MSL) at a coordinate, or null. */
  renderedGroundHeightM(lat, lon) {
    try {
      const h = this.viewer?.scene?.globe?.getHeight?.(Cesium.Cartographic.fromDegrees(lon, lat));
      return Number.isFinite(h) ? h : null;
    } catch { return null; }
  }

  /** Terrain height (metres MSL) at a coordinate, sampled from the active terrain provider. */
  async groundHeightM(lat, lon, fallbackM = 0) {
    let h = null;
    try {
      const carto = Cesium.Cartographic.fromDegrees(lon, lat);
      const res = await Cesium.sampleTerrainMostDetailed(this.viewer.terrainProvider, [carto]);
      h = res && res[0] ? res[0].height : null;
      if (h == null && this.viewer.scene.globe.getHeight) h = this.viewer.scene.globe.getHeight(carto);
    } catch { h = null; }
    return Number.isFinite(h) && h > -1000 ? h : fallbackM;
  }

  /** Tile cache, load queue and tilesLoaded state for the HUD and the capture script. */
  getTileStats() {
    const v = this.viewer;
    if (!v) return { loaded: false, active: 0, cached: 0 };
    const g = v.scene.globe;
    const surf = g._surface;
    const cache = surf && surf._tileReplacementQueue ? surf._tileReplacementQueue.count : 0;
    const queues = surf && surf._tileLoadQueueHigh ? surf._tileLoadQueueHigh.length + surf._tileLoadQueueMedium.length + surf._tileLoadQueueLow.length : (this._tileLoadProgress || 0);
    return { loaded: !!g.tilesLoaded, active: queues, cached: cache };
  }

  /** Start sampling GPU frame time (EXT_disjoint_timer_query_webgl2) and render submit time. */
  enablePerfProbe() {
    if (this._perfProbe || !this.viewer) return;
    const scene = this.viewer.scene;
    let gl = null, ext = null;
    try {
      gl = scene.context?._gl || scene.canvas.getContext("webgl2");
      ext = gl ? gl.getExtension("EXT_disjoint_timer_query_webgl2") : null;
    } catch { gl = null; ext = null; }
    const p = { gl, ext, active: null, queries: [], samples: [], submitMs: 0, tPre: 0 };
    p.pre = () => {
      p.tPre = performance.now();
      if (p.ext && gl && !p.active && p.queries.length < 8) {
        try { const q = gl.createQuery(); gl.beginQuery(p.ext.TIME_ELAPSED_EXT, q); p.active = q; } catch { p.active = null; }
      }
    };
    p.post = () => {
      p.submitMs = performance.now() - p.tPre;
      if (p.active && gl) { try { gl.endQuery(p.ext.TIME_ELAPSED_EXT); p.queries.push(p.active); } catch { /* disconnected */ } p.active = null; }
    };
    scene.preRender.addEventListener(p.pre);
    scene.postRender.addEventListener(p.post);
    this._perfProbe = p;
  }

  disablePerfProbe() {
    const p = this._perfProbe;
    if (!p) return;
    this._perfProbe = null;
    try {
      if (this.viewer) {
        this.viewer.scene.preRender.removeEventListener(p.pre);
        this.viewer.scene.postRender.removeEventListener(p.post);
      }
      if (p.gl) for (const q of p.queries) { try { p.gl.deleteQuery(q); } catch { /* ignore */ } }
      if (p.gl && p.active) { try { p.gl.deleteQuery(p.active); } catch { /* ignore */ } }
    } catch { /* ignore */ }
  }

  _pollGpuQueries() {
    const p = this._perfProbe;
    if (!p || !p.gl || !p.ext) return;
    const gl = p.gl;
    try {
      if (gl.isContextLost && gl.isContextLost()) return;
      const disjoint = gl.getParameter(p.ext.GPU_DISJOINT_EXT);
      while (p.queries.length) {
        const q = p.queries[0];
        if (!gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) break;
        p.queries.shift();
        if (!disjoint) {
          const ns = gl.getQueryParameter(q, gl.QUERY_RESULT);
          if (ns > 0 && ns < 1e9) { p.samples.push(ns / 1e6); if (p.samples.length > 30) p.samples.shift(); }
        }
        gl.deleteQuery(q);
      }
    } catch { /* private context or lost */ }
  }

  getPerfStats() {
    this._pollGpuQueries();
    const p = this._perfProbe;
    const t = this.getTileStats();
    let gpuMs = null;
    if (p && p.gl && p.ext && p.samples.length) gpuMs = p.samples.reduce((a, b) => a + b, 0) / p.samples.length;
    return { gpuMs, gpuSupported: !!(p && p.ext), renderMs: p ? p.submitMs : 0, tiles: t.cached, tilesQueued: t.active, tilesLoaded: t.loaded };
  }

  /** World position (ECEF) of a local aircraft point; useful for labels/markers. */
  worldPoint(tl, f = 0, r = 0, u = 0) {
    const w = this._localWorld(tl);
    const p = Cesium.Cartesian3.clone(w.cg, new Cesium.Cartesian3());
    Cesium.Cartesian3.add(p, Cesium.Cartesian3.multiplyByScalar(w.Fw, f, new Cesium.Cartesian3()), p);
    Cesium.Cartesian3.add(p, Cesium.Cartesian3.multiplyByScalar(w.Rw, r, new Cesium.Cartesian3()), p);
    Cesium.Cartesian3.add(p, Cesium.Cartesian3.multiplyByScalar(w.Uw, u, new Cesium.Cartesian3()), p);
    return p;
  }

  /* --------------------------- live traffic --------------------------- */
  setTrafficEnabled(enabled, airport = null) {
    const T = this.traffic;
    T.enabled = !!enabled;
    if (airport) T.airport = airport;
    if (T.timer) { clearInterval(T.timer); T.timer = null; }
    if (T.ds) T.ds.entities.removeAll();
    T.records = [];
    if (!enabled || !this.viewer || !T.airport) {
      T.source = "off";
      this.onEvent({ type: "traffic", source: "off", count: 0 });
      return;
    }
    // Start with local AI aircraft immediately; upgrade to live ADS-B when available.
    this._spawnLocalTraffic(T.airport);
    T.source = "Local AI";
    this.onEvent({ type: "traffic", source: T.source, count: T.records.length });
    this._fetchOpenSky(T.airport);
    T.timer = setInterval(() => {
      if (!T.enabled) return;
      this._fetchOpenSky(T.airport);
    }, 32000);
  }

  _newTrafficEntity(rec) {
    const e = this.traffic.ds.entities.add({
      position: Cesium.Cartesian3.fromDegrees(rec.lon, rec.lat, rec.altM),
      billboard: {
        image: IMG.plane, width: 26, height: 26, color: Cesium.Color.WHITE.withAlpha(rec.live ? 0.95 : 0.8),
        rotation: -Cesium.Math.toRadians(rec.hdg), alignedAxis: Cesium.Cartesian3.UNIT_Z,
        disableDepthTestDistance: 0,
        distanceDisplayCondition: new Cesium.DistanceDisplayCondition(0, 90000),
      },
      label: {
        text: rec.callsign, font: '600 11px "Inter", system-ui, sans-serif', fillColor: Cesium.Color.fromCssColorString(rec.live ? "#ffe27a" : "#bfe6ff"),
        outlineColor: Cesium.Color.fromCssColorString("#06111c"), outlineWidth: 2, style: Cesium.LabelStyle.FILL_AND_OUTLINE,
        pixelOffset: new Cesium.Cartesian2(0, -18), distanceDisplayCondition: new Cesium.DistanceDisplayCondition(0, 45000),
        disableDepthTestDistance: Number.POSITIVE_INFINITY, showBackground: false,
      },
    });
    rec.entity = e;
    return rec;
  }

  _spawnLocalTraffic(airport) {
    const T = this.traffic;
    T.ds.entities.removeAll(); T.records = [];
    const r0 = airport.runways?.[0];
    if (!r0) return;
    const le = r0.le, hdg = le.heading ?? 0;
    const elev = (le.elevFt ?? airport.elevFt ?? 0) * 0.3048;
    const n = this.quality.trafficLimit;
    const templates = [
      { callsign: "SKY 204", along: -14000, alt: 1600, hdg, spd: 150, lateral: 0 },
      { callsign: "AERO 318", along: -23000, alt: 2500, hdg, spd: 165, lateral: 200 },
      { callsign: "NOVA 77", along: -9000, alt: 1100, hdg, spd: 140, lateral: -150 },
      { callsign: "ATLAS 512", along: 4000, alt: 1800, hdg: hdg + 20, spd: 175, lateral: 2200 },
      { callsign: "LIMA 908", along: 12000, alt: 5200, hdg: hdg + 200, spd: 240, lateral: -3500 },
      { callsign: "ORBIT 62", along: -18000, alt: 7600, hdg: hdg + 140, spd: 270, lateral: 4800 },
    ];
    for (let i = 0; i < Math.min(n, 6); i++) {
      const t = templates[i];
      const p = destinationPoint(le.lat, le.lon, t.hdg, t.along);
      const p2 = destinationPoint(p.lat, p.lon, t.hdg + 90, t.lateral || 0);
      const rec = { callsign: t.callsign, lat: p2.lat, lon: p2.lon, altM: elev + t.alt, hdg: wrap360(t.hdg), spdKts: t.spd, live: false, local: t, baseAlt: elev + t.alt };
      T.records.push(this._newTrafficEntity(rec));
    }
  }

  async _fetchOpenSky(airport) {
    const T = this.traffic;
    if (T.fetching || !T.enabled) return;
    T.fetching = true;
    try {
      const lamin = (airport.lat - 1.4).toFixed(2), lamax = (airport.lat + 1.4).toFixed(2);
      const lomin = (airport.lon - 2.0).toFixed(2), lomax = (airport.lon + 2.0).toFixed(2);
      const query = `lamin=${lamin}&lomin=${lomin}&lamax=${lamax}&lomax=${lomax}`;
      const apiUrl = `https://opensky-network.org/api/states/all?${query}`;
      let data;
      if (Bridge.isNative) {
        // OpenSky only allows its own origin, so WKWebView pages must use the native URLSession bridge.
        data = JSON.parse(await Bridge.fetchText(apiUrl, 8000));
      } else {
        // In dev/preview Vite proxies /opensky to OpenSky; static web builds try the public URL directly.
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 8000);
        try {
          const res = await fetch(import.meta.env.DEV ? `/opensky/states/all?${query}` : apiUrl, { signal: ctrl.signal });
          if (!res.ok) throw new Error(`OpenSky HTTP ${res.status}`);
          data = await res.json();
        } finally { clearTimeout(timer); }
      }
      if (!T.enabled) { T.fetching = false; return; }
      const states = (data.states || []).filter((s) => s[5] != null && s[6] != null && s[1]);
      if (states.length) {
        const limit = this.quality.trafficLimit;
        const recs = states.slice(0, limit).map((s) => ({
          callsign: String(s[1]).trim() || s[0].toUpperCase(),
          lat: s[6], lon: s[5],
          altM: (s[13] ?? s[7] ?? 3000), hdg: wrap360(s[10] ?? 0),
          spdKts: (s[9] ?? 0) * 1.94384, live: true, icao: s[0], onGround: !!s[8],
        })).filter((r) => r.lat != null && r.lon != null);
        if (recs.length) {
          T.ds.entities.removeAll();
          T.records = recs.map((r) => this._newTrafficEntity(r));
          T.source = "OpenSky LIVE";
          T.lastLive = Date.now();
          this.onEvent({ type: "traffic", source: T.source, count: T.records.length });
        }
      }
    } catch (err) {
      // Keep local AI traffic.
      if (T.enabled && T.source !== "Local AI") { T.source = "Local AI"; this.onEvent({ type: "traffic", source: T.source, count: T.records.length }); }
    } finally { T.fetching = false; }
  }

  updateTraffic(dt) {
    const T = this.traffic;
    if (!T.enabled || !T.records.length) return;
    T.acc += dt;
    if (T.acc < 0.25) return;
    const step = T.acc; T.acc = 0;
    const airport = T.airport;
    for (const rec of T.records) {
      const distNm = rec.spdKts * (step / 3600);
      const p = destinationPoint(rec.lat, rec.lon, rec.hdg, distNm * 1852);
      rec.lat = p.lat; rec.lon = p.lon;
      if (!rec.live && airport) {
        // Respawn local AI when it strays far from the field.
        const dLat = rec.lat - airport.lat, dLon = rec.lon - airport.lon;
        if (Math.hypot(dLat, dLon) > 0.55) {
          const r0 = airport.runways?.[0];
          const hdg = r0?.le?.heading ?? 0;
          const start = destinationPoint(airport.lat, airport.lon, rec.local.hdg, -26000);
          const elev = (r0?.le?.elevFt ?? airport.elevFt ?? 0) * 0.3048;
          rec.lat = start.lat; rec.lon = start.lon; rec.altM = elev + rec.local.alt; rec.hdg = wrap360(rec.local.hdg);
        }
      }
      if (rec.entity) {
        rec.entity.position = new Cesium.ConstantPositionProperty(Cesium.Cartesian3.fromDegrees(rec.lon, rec.lat, rec.altM));
        if (rec.entity.billboard) rec.entity.billboard.rotation = new Cesium.ConstantProperty(-Cesium.Math.toRadians(rec.hdg));
      }
    }
  }

  setTrafficDisplay(show) {
    if (this.traffic.ds) this.traffic.ds.show = !!show;
  }

  setCloudDisplay(show) {
    this._cloudShow = show !== false;
    if (this.weatherFx.cloudDs) this.weatherFx.cloudDs.show = this._cloudShow;
    if (this.clouds) this.clouds.setVisible(this._cloudShow);
  }

  /**
   * Cloud layers from the weather object: cumulus with a rounded top for
   * scattered / broken cover, a flat low deck for overcast, plus a flat high
   * stratus layer. Altitudes: airport elevation + METAR cloud base (above
   * ground) + 48 m geoid offset at LOWI, in metres above the ellipsoid.
   */
  _applyCloudWeather(weather, elevM) {
    if (!this.clouds) return;
    const coverPct = weather?.cloudCoverPct ?? 0;
    const precip = weather?.precip ?? 0;
    const baseFt = weather?.cloudBaseFt ?? 4000;
    const GEOID = 48;
    if (!weather || coverPct < 15) {
      this.clouds.setLayers({ baseAlt: 0, topAlt: 0, cover: 0, density: 0, mode: 0, baseAlt2: 8600, topAlt2: 9000, cover2: 0, density2: 0 });
      return;
    }
    const baseAlt = elevM + baseFt * 0.3048 + GEOID;
    const highBase = 8600, highTop = 9000;
    if (coverPct >= 85) {
      // Thin overcast deck so a flight just above the base (s6: 4,000 ft AGL, base 3,200 ft) sits above the tops.
      const thick = 150 + precip * 30;
      const c = Math.min(1, (coverPct - 70) / 28);
      this.clouds.setLayers({
        baseAlt, topAlt: baseAlt + thick, cover: 0.80 + 0.15 * c, density: 1.5 + precip * 1.3, mode: 1,
        baseAlt2: highBase, topAlt2: highTop, cover2: 0.55, density2: 0.32,
      });
    } else {
      const cover = Cesium.Math.clamp((coverPct - 15) / 70, 0, 1);
      const thick = 900 + 600 * cover;
      this.clouds.setLayers({
        baseAlt, topAlt: baseAlt + thick, cover: cover * 0.85, density: 1.0 + precip * 0.8, mode: 0,
        baseAlt2: highBase, topAlt2: highTop, cover2: 0.22 + 0.25 * cover, density2: 0.3,
      });
    }
  }

  /** Resize helper for orientation changes. */
  resize() {
    if (this.viewer) this.viewer.resize();
  }

  dispose() {
    this._destroyed = true;
    if (this.traffic.timer) clearInterval(this.traffic.timer);
    try { this.viewer?.scene.preRender.removeEventListener(this._preRender); } catch { /* ignore */ }
    try { this.viewer?.destroy(); } catch { /* ignore */ }
    this.viewer = null;
  }
}
