/**
 * RMFS volumetric clouds (pass 1, item 2).
 *
 * A Cesium PostProcessStage that raymarches two spherical cloud shells
 * (a cumulus / low stratus layer from the METAR cloud base + cover, and a
 * flat high stratus layer) with a 3D value-noise density field, a short
 * light march toward the sun for self-shadowing and a forward-scatter term
 * for the silver lining. The stage reads the scene depth to stop at terrain
 * and runs at reduced resolution (`textureScale`) before ACES tone mapping.
 *
 * No sprites, no billboards: cloud cover, base and precipitation come from
 * the weather object passed to `setLayers`.
 */
import * as Cesium from "cesium";

const CLOUD_FS = `
uniform sampler2D colorTexture;
uniform sampler2D depthTexture;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uOrigin;
uniform float uTime;
uniform float uSteps;
uniform float uBase;
uniform float uTop;
uniform float uCover;
uniform float uDensity;
uniform float uMode;
uniform float uBase2;
uniform float uTop2;
uniform float uCover2;
uniform float uDensity2;
in vec2 v_textureCoordinates;

float hash31(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.yzx + 33.33);
  return fract((p.x + p.y) * p.z);
}

float noise3(vec3 x) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  float a = mix(hash31(i), hash31(i + vec3(1.0, 0.0, 0.0)), f.x);
  float b = mix(hash31(i + vec3(0.0, 1.0, 0.0)), hash31(i + vec3(1.0, 1.0, 0.0)), f.x);
  float c = mix(hash31(i + vec3(0.0, 0.0, 1.0)), hash31(i + vec3(1.0, 0.0, 1.0)), f.x);
  float d = mix(hash31(i + vec3(0.0, 1.0, 1.0)), hash31(i + vec3(1.0, 1.0, 1.0)), f.x);
  return mix(mix(a, b, f.y), mix(c, d, f.y), f.z);
}

// Density 0..1 at world point p for layer [lo, hi] (radii from the earth centre).
// mode 0: cumulus (rounded top), mode 1: flat deck / high stratus.
float cloudDensity(vec3 p, float lo, float hi, float cover, float dens, float mode, int oct) {
  float r = length(p);
  float h = (r - lo) / (hi - lo);
  if (h <= 0.0 || h >= 1.0) return 0.0;
  vec3 q = (p - uOrigin) * 0.001;
  float profile;
  float n;
  if (mode < 0.5) {
    profile = smoothstep(0.0, 0.12, h) * (1.0 - smoothstep(0.5, 1.0, h));
    n = 0.62 * noise3(q * 1.6 + vec3(uTime * 0.004, 0.0, 0.0)) + 0.38 * noise3(q * 3.7 + vec3(11.3, 4.1, uTime * 0.006));
  } else {
    profile = smoothstep(0.0, 0.22, h) * (1.0 - smoothstep(0.62, 1.0, h));
    n = 0.62 * noise3(q * vec3(1.7, 6.5, 1.7) + vec3(3.1, 0.0, uTime * 0.003)) + 0.38 * noise3(q * vec3(4.3, 15.0, 4.3) + vec3(7.7, 1.3, 0.0));
  }
  if (oct < 2) {
    n = noise3(q * (mode < 0.5 ? 1.6 : 2.2));
  }
  float t = 1.0 - cover;
  float d = clamp((n - t) / max(1.0 - t, 0.08), 0.0, 1.0);
  return d * profile * dens;
}

vec3 worldFromDepth(vec2 uv, float depth) {
  vec2 xy = uv * 2.0 - 1.0;
  vec4 eye = czm_inverseProjection * vec4(xy.x, xy.y, depth, 1.0);
  eye /= eye.w;
  return (czm_inverseView * eye).xyz;
}

void main() {
  vec4 scene = texture(colorTexture, v_textureCoordinates);
  vec3 ro = czm_viewerPositionWC;
  float depth = czm_readDepth(depthTexture, v_textureCoordinates);
  vec3 wp = worldFromDepth(v_textureCoordinates, depth);
  vec3 delta = wp - ro;
  float tScene = length(delta);
  if (tScene < 1.0 || tScene > 1.0e7) tScene = 1.0e7;
  vec3 rd = delta / max(tScene, 1.0e-3);
  if (depth >= 0.999999) rd = normalize(rd);

  vec3 acc = vec3(0.0);
  float trans = 1.0;
  float ro2 = dot(ro, ro);

  for (int layer = 0; layer < 2; layer++) {
    float lo = layer == 0 ? uBase : uBase2;
    float hi = layer == 0 ? uTop : uTop2;
    float cover = layer == 0 ? uCover : uCover2;
    float dens = layer == 0 ? uDensity : uDensity2;
    float mode = layer == 0 ? uMode : 1.0;
    if (cover <= 0.01 || dens <= 0.001 || hi <= lo) continue;
    float b = dot(ro, rd);
    float cLo = ro2 - lo * lo;
    float cHi = ro2 - hi * hi;
    float diskHi = b * b - cHi;
    if (diskHi < 0.0) continue;
    float sHi = sqrt(diskHi);
    float start = max(-b - sHi, 0.0);
    float end = -b + sHi;
    float diskLo = b * b - cLo;
    if (diskLo >= 0.0) {
      float sLo = sqrt(diskLo);
      if (cLo > 0.0) {
        // Camera above the lower sphere: the ray leaves the shell where it enters the lower sphere.
        float tInner = -b - sLo;
        if (tInner > start) end = min(end, tInner);
      }
      // else the camera is inside the lower sphere: start is handled below.
    }
    if (cLo < 0.0) {
      // Camera below the cloud base: the shell starts where the ray leaves the lower sphere.
      float tInnerOut = diskLo >= 0.0 ? (-b + sqrt(diskLo)) : 0.0;
      start = max(start, tInnerOut);
    }
    float t0 = start;
    float t1 = min(end, min(tScene, 90000.0));
    if (t1 - t0 < 1.0) continue;
    float tStart = t0;
    float span = min(t1 - t0, 7000.0);
    float stepLen = span / uSteps;
    float t = t0 + stepLen * 0.05;
    float ext = (mode < 0.5 ? 0.0045 : 0.0019) / (0.5 + 0.5 * uSteps / 18.0) * (18.0 / uSteps);
    for (int i = 0; i < 28; i++) {
      if (float(i) >= uSteps || trans < 0.025) break;
      vec3 p = ro + rd * t;
      float d = cloudDensity(p, lo, hi, cover, dens, mode, 2);
      if (d > 0.002) {
        float od = cloudDensity(p + uSunDir * (mode < 0.5 ? 140.0 : 60.0), lo, hi, cover, dens, mode, 1);
        od += cloudDensity(p + uSunDir * (mode < 0.5 ? 460.0 : 190.0), lo, hi, cover, dens, mode, 1);
        float sunT = exp(-od * 1.15);
        float phase = pow(max(dot(rd, uSunDir), 0.0), 6.0);
        vec3 amb = vec3(0.46, 0.53, 0.65);
        float sunK = max(uSunColor.r, max(uSunColor.g, uSunColor.b));
        vec3 lightCol = amb * (sunK * 0.52 + 0.10 + 0.14 * (1.0 - d)) + uSunColor * (0.26 + 0.80 * sunT) + uSunColor * phase * 0.55;
        float fade = 1.0 - smoothstep(16000.0, 55000.0, tStart);
        lightCol = mix(vec3(0.80, 0.83, 0.88) * max(sunK, 0.08), lightCol, fade);
        float a = 1.0 - exp(-d * stepLen * ext);
        acc += trans * a * lightCol;
        trans *= 1.0 - a;
      }
      t += stepLen;
    }
  }
  out_FragColor = vec4(scene.rgb * trans + acc, 1.0);
}
`;

export class CloudPass {
  constructor() {
    this.stage = null;
    this.visible = true;
    this.hasClouds = false;
    this.qualityName = "high";
    this.textureScale = 0.5;
    this.steps = 18;
    this.state = {
      baseAlt: 2000, topAlt: 3000, cover: 0, density: 1, mode: 0,
      baseAlt2: 8600, topAlt2: 9000, cover2: 0, density2: 0.3,
    };
    this._env = { sunDir: null, sunColor: null, origin: null };
  }

  /** Add the PostProcessStage. Call before the ACES stage so clouds are tone mapped. */
  install(scene) {
    // Cloud shells are spheres about the earth centre at the local ellipsoid radius
    // (radius varies ~3 km between 0 and 47 deg latitude, so a mean radius shifts the deck by kilometres).
    const rRef = () => this._env.rRef?.() || 6371000;
    this.stage = scene.postProcessStages.add(new Cesium.PostProcessStage({
      name: "rmfs_clouds",
      fragmentShader: CLOUD_FS,
      textureScale: this.textureScale,
      uniforms: {
        uSunDir: () => this._env.sunDir?.() || new Cesium.Cartesian3(0, 0, 1),
        uSunColor: () => this._env.sunColor?.() || new Cesium.Cartesian3(1, 1, 1),
        uOrigin: () => this._env.origin?.() || Cesium.Cartesian3.ZERO,
        uTime: () => performance.now() * 0.001,
        uSteps: () => this.steps,
        uBase: () => rRef() + this.state.baseAlt,
        uTop: () => rRef() + this.state.topAlt,
        uCover: () => this.state.cover,
        uDensity: () => this.state.density,
        uMode: () => this.state.mode,
        uBase2: () => rRef() + this.state.baseAlt2,
        uTop2: () => rRef() + this.state.topAlt2,
        uCover2: () => this.state.cover2,
        uDensity2: () => this.state.density2,
      },
      enabled: false,
    }));
  }

  /** Frame-varying environment from the engine (callbacks in world coordinates). */
  attach(env) { this._env = env; }
  get rRef() { return this._env.rRef?.() || 6371000; }

  setQuality(name, fxOn) {
    this.qualityName = name;
    const q = {
      low: { scale: 0.34, steps: 10 }, medium: { scale: 0.42, steps: 14 },
      high: { scale: 0.5, steps: 18 }, ultra: { scale: 0.5, steps: 22 },
    }[name] || { scale: 0.5, steps: 18 };
    this.textureScale = q.scale; this.steps = q.steps;
    if (this.stage) { try { this.stage.textureScale = q.scale; } catch { /* older api */ } }
    this._sync();
  }

  setVisible(on) { this.visible = on !== false; this._sync(); }

  /** Layer geometry from the weather object (altitudes are metres above the ellipsoid). */
  setLayers({ baseAlt, topAlt, cover, density, mode, baseAlt2, topAlt2, cover2, density2 }) {
    Object.assign(this.state, { baseAlt, topAlt, cover, density, mode, baseAlt2, topAlt2, cover2, density2 });
    this.hasClouds = (cover > 0.01 && topAlt > baseAlt) || (cover2 > 0.01 && topAlt2 > baseAlt2);
    this._sync();
  }

  _sync() { if (this.stage) this.stage.enabled = !!(this.visible && this.hasClouds); }
}
