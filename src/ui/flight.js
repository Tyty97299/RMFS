/**
 * In-flight controller: physics loop, input devices, cameras, autopilot MCP,
 * throttles, systems, GPWS callouts, replay, pause menu and landing summary.
 */
import { createScenario } from "../sim/Scenario.js";
import { fetchWeather, timeForPreset, formatWind, lightingPhase } from "../sim/Weather.js";
import { GPWS } from "../sim/GPWS.js";
import { rateLanding } from "../sim/FlightPhysics.js";
import {
  airports, pickPreferredRunway, listRunwayEnds, ilsInfo, getLivery, distanceBetween,
} from "../data/index.js";
import { greatCirclePoints, haversineNm, wrap360, clamp, formatDuration, initialBearing, destinationPoint, NM_TO_M } from "../sim/geo.js";
import { state, haptic, addLogbookEntry } from "../store.js";
import { Bridge } from "../native/Bridge.js";
import { qs, qsa, toast, openModal, closeModal, currentModal, esc, fmtDate } from "./dom.js";

const CAMERAS = ["cockpit", "chase", "wing-left", "wing-right", "tower", "flyby", "drone"];
const CAM_LABELS = { cockpit: "Cockpit", chase: "Chase", "wing-left": "Wing L", "wing-right": "Wing R", tower: "Tower", flyby: "Flyby", drone: "Drone" };
const FAILURES = [
  { id: "engine1", label: "ENG 1 FLAMEOUT" }, { id: "engine2", label: "ENG 2 FLAMEOUT" },
  { id: "gearStuck", label: "GEAR STUCK" }, { id: "flapJam", label: "FLAP JAM" },
  { id: "hydraulics", label: "HYDRAULIC LEAK" }, { id: "birdstrike", label: "BIRD STRIKE" },
  { id: "instruments", label: "DISPLAY LOSS" },
];

function buildRoute(dep, arr, activeAtArrival) {
  if (dep.icao === arr.icao) return [{ name: arr.icao, lat: arr.lat, lon: arr.lon }];
  const pts = greatCirclePoints(dep.lat, dep.lon, arr.lat, arr.lon, 4);
  const names = ["TOC", "CRZ", "TOD"];
  return pts.slice(1).map((p, i) => ({ name: i === pts.length - 2 ? arr.icao : names[Math.min(i, 2)], lat: p[0], lon: p[1] }));
}

export class FlightController {
  constructor(app) {
    this.app = app;
    this.engine = app.engine;
    this.audio = app.audio;
    this.instruments = app.instruments;
    this.root = qs("#screen-flight");
    this.el = {};
    this.active = false;
    this.paused = false;
    this.token = 0;
    this.ctx = null;
    this.phase = null;
    this.camera = "chase";
    this.lever = 0; this.leverTarget = 0; this.leverDrag = false;
    this.input = { keyPitch: 0, keyRoll: 0, keyYaw: 0, btnPitch: 0, btnRoll: 0, joyX: 0, joyY: 0, rudder: 0, tiltRoll: 0, tiltPitch: 0, smoothRoll: 0, smoothPitch: 0, smoothYaw: 0 };
    this.keys = new Set();
    this.tiltZero = null; this.tiltRaw = { beta: 0, gamma: 0 };
    this.snapshots = []; this.snapAccum = 0; this.snapMax = 360;
    this.replay = { active: false, frames: [], idx: 0, acc: 0 };
    this.gpws = new GPWS();
    this.phaseAtArrival = false;
    this.time = 0; this.hudAccum = 0; this.fpsAccum = 0; this.fpsFrames = 0; this.clockAccum = 0;
    this.summaryShown = false; this.crashShown = false; this.touchdown = null;
    this.warnings = [];
    this.calloutTimer = null;
    this.hintTimer = null;
    this.rafHandle = 0;
    this.frozen = false; // scripted capture hold: physics paused, rendering and perf sampling continue
    this.perf = { frames: [], lastSample: 0, jsEma: 0, lastStats: null };
    this._bind();
  }

  /* ============================== setup / DOM ============================== */
  _bind() {
    const $ = (sel) => qs(sel.startsWith("#") ? sel : "#" + sel);
    this.el = {
      dock: $("#inst-dock"), cameraBar: $("#camera-bar"), mcp: $("#mcp-panel"),
      alert: $("#alert-banner"), callout: $("#callout"), replayBanner: $("#replay-banner"), replayTime: $("#replay-time"),
      stick: $("#stick-zone"), rudder: $("#rudder"), joystick: $("#pad-joystick"), joyKnob: $("#joy-knob"), padButtons: qs(".pad-buttons", this.root), padTilt: $("#pad-tilt"),
      throttleTrack: $("#throttle-track"), throttleHandle: $("#throttle-handle"), thrFill: $("#thr-fill"), thrPct: $("#throttle-pct"), thrLimit: $("#throttle-limit"),
      rain: $("#rain-layer"), lookHint: $("#look-hint"), routeTitle: $("#ft-route-title"), acLabel: $("#ft-aircraft-label"),
      wxChip: $("#ft-wx-chip"), trafficChip: $("#ft-traffic-chip"), fps: $("#ft-fps"),
      gear: $("#btn-gear"), flapsVal: $("#flaps-val"), spoilerArm: $("#btn-spoiler-arm"), spoilerDeploy: $("#btn-spoiler-deploy"),
      autoBrake: $("#btn-autobrake"), parkBrake: $("#btn-parkbrake"), pushback: $("#btn-pushback"), ecamBtn: $("#btn-ecam"),
      perfOverlay: $("#perf-overlay"), perfFps: $("#perf-fps"), perfLow: $("#perf-low"), perfGpu: $("#perf-gpu"), perfCpu: $("#perf-cpu"),
      perfJs: $("#perf-js"), perfMem: $("#perf-mem"), perfTiles: $("#perf-tiles"), perfCache: $("#perf-cache"), perfRender: $("#perf-render"),
    };
    // Pause / MCP / camera
    $("#btn-pause").addEventListener("click", () => { this.audio.oneShot("click"); this.openPause(); });
    $("#btn-mcp-toggle").addEventListener("click", () => { this.el.mcp.classList.toggle("hidden"); haptic("light"); this.audio.oneShot("click"); this._updateMcpPanel(); });
    qsa(".cam-btn", this.root).forEach((b) => b.addEventListener("click", () => { this.setCamera(b.dataset.cam); }));
    // Systems buttons
    this.el.gear.addEventListener("click", () => this.toggleGear());
    $("#btn-flaps-down").addEventListener("click", () => this.changeFlaps(-1));
    $("#btn-flaps-up").addEventListener("click", () => this.changeFlaps(1));
    this.el.spoilerArm.addEventListener("click", () => this.toggleSpoilersArm());
    const sd = this.el.spoilerDeploy;
    sd.addEventListener("pointerdown", (e) => { e.preventDefault(); this._setManualSpoilers(true); });
    for (const ev of ["pointerup", "pointerleave", "pointercancel"]) sd.addEventListener(ev, () => this._setManualSpoilers(false));
    this.el.autoBrake.addEventListener("click", () => this.cycleAutobrake());
    this.el.parkBrake.addEventListener("click", () => this.toggleParkBrake());
    this.el.pushback.addEventListener("click", () => this.startPushback());
    this.el.ecamBtn.addEventListener("click", () => this.toggleEcam());
    // Throttle drag
    const tr = this.el.throttleTrack;
    tr.addEventListener("pointerdown", (e) => { e.preventDefault(); this.leverDrag = true; try { tr.setPointerCapture(e.pointerId); } catch { /* ignore */ } this.audio.resume(); this._throttleFromPointer(e); });
    tr.addEventListener("pointermove", (e) => { if (this.leverDrag) this._throttleFromPointer(e); });
    for (const ev of ["pointerup", "pointercancel"]) tr.addEventListener(ev, () => { this.leverDrag = false; });
    tr.addEventListener("wheel", (e) => { e.preventDefault(); this._setManualThrottle(clamp((this.leverTarget) - Math.sign(e.deltaY) * 0.05, -0.25, 1)); }, { passive: false });
    qsa("[data-thr]", this.root).forEach((b) => b.addEventListener("click", () => {
      this.audio.resume();
      this._setManualThrottle(parseFloat(b.dataset.thr));
      this.audio.oneShot("switch"); haptic("light");
    }));
    // MCP
    this._bindMcp();
    // Joystick pad
    const joy = this.el.joystick;
    const joyMove = (e) => {
      const r = joy.getBoundingClientRect(); const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      const rad = r.width / 2 - 6;
      let dx = (e.clientX - cx) / rad, dy = (e.clientY - cy) / rad;
      const len = Math.hypot(dx, dy); if (len > 1) { dx /= len; dy /= len; }
      const dead = 0.07; const k = Math.max(0, (Math.min(1, len) - dead) / (1 - dead)); const kl = Math.hypot(dx, dy) || 1;
      const ox = (dx / kl) * k, oy = (dy / kl) * k;
      this.input.joyX = ox; this.input.joyY = -oy;
      this.el.joyKnob.style.transform = `translate(calc(-50% + ${ox * rad * 0.72}px), calc(-50% + ${oy * rad * 0.72}px))`;
    };
    joy.addEventListener("pointerdown", (e) => { e.preventDefault(); this.audio.resume(); try { joy.setPointerCapture(e.pointerId); } catch { /* ignore */ } this.tiltZero = this.tiltZero; joyMove(e); });
    joy.addEventListener("pointermove", (e) => { if (joy.hasPointerCapture?.(e.pointerId)) joyMove(e); });
    const joyEnd = () => { this.input.joyX = 0; this.input.joyY = 0; this.el.joyKnob.style.transform = "translate(-50%, -50%)"; };
    for (const ev of ["pointerup", "pointercancel", "lostpointercapture"]) joy.addEventListener(ev, joyEnd);
    // D-pad buttons
    qsa("[data-dir]", this.root).forEach((b) => {
      const dir = b.dataset.dir;
      const down = (e) => {
        e.preventDefault(); this.audio.resume();
        if (dir === "up") this.input.btnPitch = 1; else if (dir === "down") this.input.btnPitch = -1;
        if (dir === "left") this.input.btnRoll = -1; else if (dir === "right") this.input.btnRoll = 1;
        b.classList.add("pressed"); haptic("light");
      };
      const up = () => {
        if (dir === "up" || dir === "down") this.input.btnPitch = 0;
        if (dir === "left" || dir === "right") this.input.btnRoll = 0;
        b.classList.remove("pressed");
      };
      b.addEventListener("pointerdown", down);
      for (const ev of ["pointerup", "pointerleave", "pointercancel"]) b.addEventListener(ev, up);
    });
    // Rudder
    this.el.rudder.addEventListener("input", () => { this.input.rudder = parseFloat(this.el.rudder.value) || 0; });
    for (const ev of ["pointerup", "touchend", "change"]) this.el.rudder.addEventListener(ev, () => {
      setTimeout(() => { this.input.rudder = 0; this.el.rudder.value = "0"; }, 60);
    });
    $("#btn-tilt-cal").addEventListener("click", () => { this.calibrateTilt(); haptic("medium"); });
    $("#btn-replay-stop").addEventListener("click", () => this.stopReplay());
    // Keyboard
    this._onKeyDown = (e) => this._handleKey(e, true);
    this._onKeyUp = (e) => this._handleKey(e, false);
    window.addEventListener("keydown", this._onKeyDown);
    window.addEventListener("keyup", this._onKeyUp);
    this._onOrient = (e) => this._handleOrientation(e);
  }

  _bindMcp() {
    const ap = () => this.phase?.autopilot;
    const click = (sel, fn) => qs(sel).addEventListener("click", () => {
      const a = ap(); if (!a) return;
      this.audio.oneShot("click"); haptic("light");
      fn(a); this._updateMcpPanel();
    });
    click("#mcp-ap", (a) => {
      const was = a.apOn;
      const r = a.toggleAP();
      if (!was && !r) toast("Autopilot unavailable on the ground", "warn");
      else { toast(r ? "AP1 engaged" : "AP disconnected", r ? "ok" : "warn"); this.audio.oneShot(r ? "autopilot" : "warn"); }
      if (r) { this._syncThrottleFromAp(); this._updateMcpPanel(); }
    });
    click("#mcp-athr", (a) => {
      const r = a.toggleAThr();
      toast(r ? "A/THR engaged" : "A/THR off — manual thrust", r ? "ok" : "info");
      if (r) this._syncThrottleFromAp(); else { this.leverTarget = this.lever; this.leverDrag = false; }
    });
    click("#mcp-spdmode", (a) => { a.setSpeedMode(); toast(a.speedMode === "MACH" ? "Speed mode: MACH" : "Speed mode: IAS", "info"); });
    click("#mcp-lnav", (a) => {
      if (!a.route.length) { toast("No route in the FMS — use HDG", "warn"); return; }
      a.selectLateral("LNAV"); toast("LNAV engaged", "ok");
    });
    click("#mcp-vnav", (a) => { a.selectVertical("VNAV"); toast("VNAV path", "ok"); });
    click("#mcp-app", (a) => {
      const ok = a.armApproach();
      if (ok) { toast("APP armed — LOC + G/S capture", "ok"); this.el.mcp.classList.remove("hidden"); } else toast("Cannot arm APP on the ground", "warn");
    });
    click("#mcp-alt-hold", (a) => { a.selectVertical("ALT"); toast(`ALT hold ${a.mcp.altFt.toLocaleString("en-US")} ft`, "ok"); });
    click("#mcp-vs-mode", (a) => { a.selectVertical("VS"); toast(`VS ${a.mcp.vsFpm >= 0 ? "+" : ""}${a.mcp.vsFpm} fpm`, "ok"); });
    click("#mcp-hdg-mode", (a) => { a.selectLateral("HDG"); toast(`HDG ${String(a.mcp.hdgDeg).padStart(3, "0")}°`, "ok"); });
    click("#mcp-hdg-sync", (a) => { a.mcp.hdgDeg = Math.round(this._tl?.headingDeg || 0) % 360; this._updateMcpPanel(); });
    const repeat = (sel, delta) => {
      const btn = qs(sel);
      let holdT = null, rep = null;
      const fire = () => {
        const a = ap(); if (!a) return;
        const tl = this._tl;
        if (delta.key === "spd") {
          if (a.speedMode === "MACH") a.mcp.mach = clamp(a.mcp.mach + delta.v * 0.01, 0.5, 0.9);
          else { a.mcp.speedKt = clamp(a.mcp.speedKt + delta.v, 100, 380); if (a.apOn && !a.aThr && tl && !tl.onGround) a.aThr = true; }
        } else if (delta.key === "hdg") a.mcp.hdgDeg = wrap360(Math.round((a.mcp.hdgDeg + delta.v) / 1) % 360);
        else if (delta.key === "alt") {
          const next = clamp(a.mcp.altFt + delta.v, 0, 45000);
          if (["GS", "FLARE"].includes(a.verticalMode) || a.appArmed) a.mcp.altFt = next; else a.setAltitude(next);
        } else if (delta.key === "vs") {
          a.mcp.vsFpm = clamp(a.mcp.vsFpm + delta.v, -6000, 6000);
          if (a.verticalMode !== "VS") a.selectVertical("VS");
        }
        this.audio.oneShot("click"); haptic("light"); this._updateMcpPanel();
      };
      btn.addEventListener("pointerdown", (e) => {
        e.preventDefault(); fire();
        holdT = setTimeout(() => { rep = setInterval(fire, 90); }, 380);
      });
      const stop = () => { clearTimeout(holdT); clearInterval(rep); holdT = null; rep = null; };
      for (const ev of ["pointerup", "pointerleave", "pointercancel"]) btn.addEventListener(ev, stop);
    };
    repeat("#mcp-spd-dec", { key: "spd", v: -5 }); repeat("#mcp-spd-inc", { key: "spd", v: 5 });
    repeat("#mcp-hdg-dec", { key: "hdg", v: -5 }); repeat("#mcp-hdg-inc", { key: "hdg", v: 5 });
    repeat("#mcp-alt-dec", { key: "alt", v: -1000 }); repeat("#mcp-alt-inc", { key: "alt", v: 1000 });
    repeat("#mcp-vs-dec", { key: "vs", v: -500 }); repeat("#mcp-vs-inc", { key: "vs", v: 500 });
  }

  /* ============================== start / phases ============================== */
  async start(opts) {
    const token = ++this.token;
    this.active = true;
    this.paused = false; this.summaryShown = false; this.crashShown = false; this.touchdown = null;
    this.ctx = { ...opts };
    this.dep = opts.dep; this.arr = opts.arr;
    this.app.setLoading(true, `Preparing ${opts.dep.icao} → ${opts.arr.icao}…`);
    try {
      if (!this.ctx.weatherDep) this.ctx.weatherDep = await fetchWeather(this.dep.icao);
      if (!this.ctx.weatherArr) this.ctx.weatherArr = this.arr.icao === this.dep.icao ? this.ctx.weatherDep : await fetchWeather(this.arr.icao);
      if (token !== this.token) return;
      await this._loadPhase(opts.mode || "runway", token);
    } catch (err) {
      console.error("Flight start failed", err);
      toast("Could not start the flight: " + (err?.message || err), "error");
      this.app.exitFlight("menu");
    } finally {
      if (token === this.token) this.app.setLoading(false);
    }
  }

  async _loadPhase(mode, token) {
    const settings = state.settings;
    const atArrival = mode === "final3" || mode === "final10";
    const airport = atArrival ? this.arr : this.dep;
    let weather = atArrival ? this.ctx.weatherArr : this.ctx.weatherDep;
    if (!weather) {
      weather = await fetchWeather(airport.icao);
      if (atArrival) this.ctx.weatherArr = weather; else this.ctx.weatherDep = weather;
    }
    if (token !== this.token) return;
    // Runway end: planner selection if compatible, else the best wind end.
    let spec = atArrival ? this.ctx.arrRunwaySpec : this.ctx.depRunwaySpec;
    const valid = spec && airport.runways.some((r) => String(r.id) === String(spec.runwayId) && r[spec.end]);
    if (!valid) {
      const pref = pickPreferredRunway(airport, weather.windDirDeg || 0, weather.windSpeedKt || 0);
      spec = pref ? { runwayId: pref.runwayId, end: pref.end, ident: pref.ident } : null;
    }
    const route = buildRoute(this.dep, this.arr, atArrival);
    const sc = createScenario({
      aircraft: this.ctx.aircraft, airport, runwaySpec: spec, mode,
      weather: this._physicsWeather(weather), route, assists: settings.assists,
      load: atArrival ? null : (this.ctx.load || null),
    });
    this.phaseAtArrival = atArrival;
    this.phase = { ...sc, airport, weather, mode, runwaySpec: spec };
    this.runway = sc.runway;
    this.physics = sc.physics; this.autopilot = sc.autopilot;
    this.ils = ilsInfo(airport, { ident: sc.runwaySpec.ident, heading: sc.runway.headingDeg });
    this.traffic = [];
    this.nearby = this._nearbyAirports(airport.lat, airport.lon, 130);
    this.gpws.reset();
    this.snapshots = []; this.snapAccum = 0; this.replay.active = false;
    this.el.replayBanner.classList.add("hidden");
    this.warnings = []; this.summaryShown = false; this.crashShown = false; this.touchdown = null;
    this.flightTime = 0; this.maxAltFt = sc.physics.getTelemetry().altFt || 0;
    this.time = 0; this.hudAccum = 0; this.clockAccum = 0;
    this._lastStallCall = -99; this._lastOverspeedCall = -99; this._lastStallTick = -99;
    this._lowSpeedHint = false;
    // Reset input + throttle lever.
    this.input.keyPitch = this.input.keyRoll = this.input.keyYaw = 0;
    this.input.btnPitch = this.input.btnRoll = this.input.joyX = this.input.joyY = this.input.rudder = 0;
    this.input.smoothPitch = this.input.smoothRoll = this.input.smoothYaw = 0;
    const ctl = sc.physics.getControls();
    this._setManualThrottleSilent(ctl.throttle || 0);
    if (mode === "final3" || mode === "final10") {
      this.leverTarget = 0.48; this.lever = 0.48; // A/THR takes over immediately.
    }
    this._switchInputMode(settings.controlMode, false);
    this.mcpDirty = true;
    this._setupTilt();

    const engine = this.engine;
    engine.setMenuMode(false);
    engine.setCloudDisplay(settings.showClouds);
    engine.setWeatherClouds(weather, airport.lat, airport.lon, airport.elevM || (airport.elevFt || 0) * 0.3048);
    engine.setTimeOfDay({ preset: settings.timePreset, weather, lon: airport.lon, date: this.ctx.timeDate || null });
    engine.setOsmEnrichment(settings.osmBuildings);
    await engine.loadAirport(airport, { enrich: settings.osmBuildings });
    if (token !== this.token) return;
    engine.setTrafficEnabled(!!settings.showTraffic, airport);
    engine.clearTrails();
    const customUrl = this.ctx.livery?.customImage || null;
    await engine.prepareAircraft({ aircraft: this.ctx.aircraft, livery: this.ctx.livery, customImageUrl: customUrl, controls: ctl });
    if (token !== this.token) return;
    const cam = this.ctx.initialCamera || this.camera || "chase";
    this.camera = CAMERAS.includes(cam) ? cam : "chase";
    engine.setCameraMode(this.camera);
    this.frozen = false;
    this._updateCameraButtons();
    this.applyPerfSetting();
    this._updateAtmosphereOverlay();
    this._updateHeader();
    // First frame immediately so there is no empty frame after load.
    const tl = sc.physics.getTelemetry();
    this._tl = tl;
    engine.updateAircraft(tl, ctl, 0.016);
    engine.updateCamera(tl, 0.016);
    this._renderInstruments(tl);
    if (this.audio.ready) { this.audio.setActive(true); this.audio.update(tl, ctl, 0.033); this.audio.oneShot("chime"); }
    if (atArrival) toast("Autoland engaged · APP armed — sit back or take over", "ok", 3200);
    else if (mode === "runway") toast("Cleared for takeoff · push throttles to TO/GA", "info", 2800);
    else if (mode === "gate") toast("At gate · release the parking brake and request pushback", "info", 3000);
    this.touchdown = null;
  }

  _physicsWeather(w) {
    return {
      windDirDeg: w.windDirDeg || 0, windSpeedKt: w.windSpeedKt || 0, windGustKt: w.windGustKt || 0,
      tempC: w.tempC ?? 15, qnhHpa: w.qnhHpa ?? 1013, turbulence: w.turbulence ?? 0.04,
      cloudBaseFt: w.cloudBaseFt ?? 5000, cloudCoverPct: w.cloudCoverPct ?? 20, precip: w.precip ?? 0,
    };
  }

  _nearbyAirports(lat, lon, radiusNm) {
    const list = [];
    for (const a of airports) {
      const d = haversineNm(lat, lon, a.lat, a.lon);
      if (d <= radiusNm) list.push({ a, d });
    }
    list.sort((x, y) => x.d - y.d);
    return list.slice(0, 12).map((x) => x.a);
  }

  _updateHeader() {
    const { dep, arr, aircraft, livery } = this.ctx || {};
    if (!dep || !arr) return;
    qs("#ft-route-title").textContent = `${dep.icao} → ${arr.icao}`;
    qs("#ft-aircraft-label").textContent = `${aircraft.name} · ${livery.name}`;
  }

  /* ============================== input ============================== */
  _switchInputMode(mode, announce = true) {
    const m = ["buttons", "joystick", "tilt"].includes(mode) ? mode : "buttons";
    this.el.stick.dataset.mode = m;
    this.el.padButtons.classList.toggle("hidden", m !== "buttons");
    this.el.joystick.classList.toggle("hidden", m !== "joystick");
    this.el.padTilt.classList.toggle("hidden", m !== "tilt");
    if (m !== "joystick") { this.input.joyX = 0; this.input.joyY = 0; }
    if (m !== "buttons") { this.input.btnPitch = 0; this.input.btnRoll = 0; }
    if (announce) toast(m === "tilt" ? "Tilt steering on — calibrate neutral in level position" : m === "joystick" ? "Virtual joystick on" : "Button controls on", "info");
  }

  _setupTilt() {
    window.removeEventListener("deviceorientation", this._onOrient);
    if (state.settings.controlMode === "tilt") {
      const attach = () => { window.addEventListener("deviceorientation", this._onOrient); this.calibrateTilt(); };
      const D = window.DeviceOrientationEvent;
      if (D && typeof D.requestPermission === "function") {
        D.requestPermission().then((r) => { if (r === "granted") attach(); else { toast("Motion access denied — using buttons", "warn"); this._switchInputMode("buttons"); } }).catch(() => { toast("Motion unavailable — using buttons", "warn"); this._switchInputMode("buttons"); });
      } else if (D) attach();
      else { toast("No gyroscope on this device — using buttons", "warn"); this._switchInputMode("buttons"); }
    } else {
      this.input.tiltRoll = 0; this.input.tiltPitch = 0;
    }
  }
  calibrateTilt() {
    this.tiltZero = { beta: this.tiltRaw.beta || 0, gamma: this.tiltRaw.gamma || 0 };
    this.input.tiltRoll = 0; this.input.tiltPitch = 0;
    toast("Tilt neutral calibrated", "ok", 1600);
  }
  _handleOrientation(e) {
    if (this.tiltRaw.beta == null) { this.tiltRaw.beta = 0; this.tiltRaw.gamma = 0; }
    if (e.beta == null && e.gamma == null) return;
    this.tiltRaw = { beta: e.beta || 0, gamma: e.gamma || 0 };
    if (!this.tiltZero) { this.tiltZero = { beta: e.beta || 0, gamma: e.gamma || 0 }; return; }
    const angle = (screen.orientation?.angle ?? window.orientation ?? 0) % 360;
    const sens = state.settings.tiltSensitivity || 1;
    const db = this.tiltRaw.beta - this.tiltZero.beta, dg = this.tiltRaw.gamma - this.tiltZero.gamma;
    let roll, pitch;
    if (angle === 90) { roll = db / 20; pitch = -dg / 18; }
    else if (angle === 270 || angle === -90) { roll = -db / 20; pitch = dg / 18; }
    else { roll = dg / 20; pitch = -db / 18; }
    const dead = 0.06;
    const shape = (v) => { const a = Math.abs(v); return a < dead ? 0 : clamp((a - dead) / (1 - dead), 0, 1) * Math.sign(v); };
    this.input.tiltRoll = clamp(shape(roll) * sens, -1, 1);
    this.input.tiltPitch = clamp(shape(-pitch) * sens, -1, 1);
  }

  _handleKey(e, down) {
    if (!this.active) return;
    const tag = (e.target?.tagName || "").toLowerCase();
    if (tag === "input" || tag === "textarea" || tag === "select") return;
    if (currentModal()) {
      if (down && e.key === "Escape") { /* handled by modal */ }
      return;
    }
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", " "].includes(e.key)) e.preventDefault();
    if (down) {
      if (this.keys.has(k)) return;
      this.keys.add(k);
      switch (k) {
        case "ArrowUp": case "w": case "W": this.input.keyPitch = 1; break;
        case "ArrowDown": case "s": case "S": this.input.keyPitch = -1; break;
        case "ArrowLeft": this.input.keyRoll = -1; break;
        case "ArrowRight": this.input.keyRoll = 1; break;
        case "a": case "A": this.input.keyYaw = -1; break;
        case "d": case "D": this.input.keyYaw = 1; break;
        case "p": case "P": case "Escape": this.openPause(); break;
        case "c": case "C": this.cycleCamera(); break;
        case "g": case "G": this.toggleGear(); break;
        case "f": case "F": this.changeFlaps(e.shiftKey ? -1 : 1); break;
        case "v": case "V": this.toggleSpoilersArm(); break;
        case "b": case "B": this.toggleParkBrake(); break;
        case "t": case "T": this._setManualThrottle(1); this.audio.resume(); break;
        case "=": case "+": this._setManualThrottle(clamp(this.leverTarget + 0.05, -0.25, 1)); this.audio.resume(); break;
        case "-": case "_": this._setManualThrottle(clamp(this.leverTarget - 0.05, -0.25, 1)); this.audio.resume(); break;
        case "1": this.setCamera("cockpit"); break;
        case "2": this.setCamera("chase"); break;
        case "3": this.setCamera("wing-left"); break;
        case "4": this.setCamera("wing-right"); break;
        case "5": this.setCamera("tower"); break;
        case "6": this.setCamera("flyby"); break;
        case "7": this.setCamera("drone"); break;
        default: break;
      }
    } else {
      this.keys.delete(k);
      switch (k) {
        case "ArrowUp": case "w": case "W": if (this.input.keyPitch > 0) this.input.keyPitch = this.keys.has("ArrowDown") || this.keys.has("s") ? -1 : 0; break;
        case "ArrowDown": case "s": case "S": if (this.input.keyPitch < 0) this.input.keyPitch = this.keys.has("ArrowUp") || this.keys.has("w") ? 1 : 0; break;
        case "ArrowLeft": if (this.input.keyRoll < 0) this.input.keyRoll = 0; break;
        case "ArrowRight": if (this.input.keyRoll > 0) this.input.keyRoll = 0; break;
        case "a": case "A": if (this.input.keyYaw < 0) this.input.keyYaw = this.keys.has("d") ? 1 : 0; break;
        case "d": case "D": if (this.input.keyYaw > 0) this.input.keyYaw = this.keys.has("a") ? -1 : 0; break;
        default: break;
      }
    }
  }

  /* ============================== controls ============================== */
  _setManualThrottleSilent(v) { this.lever = v; this.leverTarget = v; this._renderThrottle(v); }
  _syncThrottleFromAp() { this.leverTarget = this.lever; }
  _setManualThrottle(v) {
    v = clamp(v, -0.25, 1);
    // Snap to detents.
    for (const d of [1, 0.9, 0.8, 0, -0.25]) if (Math.abs(v - d) < 0.035) v = d;
    const ap = this.phase?.autopilot;
    if (ap && ap.aThr) {
      ap.aThr = false;
      toast("A/THR off — manual thrust", "info", 1800);
      this._updateMcpPanel();
    }
    this.leverTarget = v;
    this.lever = v;
    this.audio.setActive(true);
    this._renderThrottle(v);
  }
  _throttleFromPointer(e) {
    const r = this.el.throttleTrack.getBoundingClientRect();
    const f = clamp((e.clientY - r.top) / Math.max(1, r.height), 0, 1);
    this._setManualThrottle(1 - f * 1.25);
  }
  _renderThrottle(v) {
    const f = clamp((1 - v) / 1.25, 0, 1);
    this.el.throttleHandle.style.top = `${(f * 100).toFixed(1)}%`;
    this.el.thrFill.style.top = `${(f * 100).toFixed(1)}%`;
    const rev = v < -0.02;
    this.el.thrPct.textContent = rev ? `REV ${Math.round(Math.min(1, -v * 4) * 100)}%` : `${Math.round(Math.max(0, v) * 100)}%`;
    this.el.throttleHandle.classList.toggle("rev", rev);
  }
  toggleGear() {
    if (!this.physics) return;
    const c = this.physics.getControls();
    const ok = this.physics.setGear(!c.gearDown);
    if (ok) { this.audio.oneShot("gear"); haptic("medium"); toast(c.gearDown ? "Gear up" : "Gear down", "info", 1400); }
    this._updateSystemsBar();
  }
  changeFlaps(dir) {
    if (!this.physics) return;
    const c = this.physics.getControls();
    const ac = this.ctx.aircraft;
    const next = clamp((c.flapsIndex || 0) + dir, 0, ac.flapSettings.length - 1);
    if (next !== c.flapsIndex) {
      const ok = this.physics.setFlaps(next);
      if (ok) { this.audio.oneShot("flap"); haptic("light"); toast(`Flaps ${ac.flapSettings[next].label}`, "info", 1400); }
    } else if (dir > 0) toast("Flaps FULL", "info", 1200);
    this._updateSystemsBar();
  }
  toggleSpoilersArm() {
    if (!this.physics) return;
    const c = this.physics.getControls();
    const armed = this.physics.armSpoilers(!c.spoilersArmed);
    this.audio.oneShot("switch"); haptic("light");
    toast(armed ? "Spoilers armed" : "Spoilers disarmed", "info", 1400);
    this._updateSystemsBar();
  }
  _setManualSpoilers(on) {
    if (!this.physics) return;
    const c = this.physics.getControls();
    if (on) {
      if (c.spoilersArmed && !this._tl?.onGround) { toast("Spoilers are armed — they deploy on touchdown", "info", 1600); return; }
      this.physics.controls.spoilers = 1;
      this.audio.oneShot("flap"); haptic("light");
    } else {
      // Keep deployed on ground if armed auto-deploy happened; else stow.
      if (!(c.spoilersArmed && this._tl?.onGround)) this.physics.controls.spoilers = 0;
    }
    this._updateSystemsBar();
  }
  cycleAutobrake() {
    if (!this.physics) return;
    const c = this.physics.getControls();
    const next = ((c.autobrake || 0) + 1) % 5;
    this.physics.setAutobrake(next);
    this.audio.oneShot("switch"); haptic("light");
    this._updateSystemsBar();
  }
  toggleParkBrake() {
    if (!this.physics) return;
    const c = this.physics.getControls();
    this.physics.setParkingBrake(!c.parkingBrake);
    this.audio.oneShot("switch"); haptic("medium");
    this._updateSystemsBar();
  }
  startPushback() {
    if (!this.physics) return;
    if (this.physics.startPushback()) { toast("Pushback started", "info", 1600); haptic("medium"); }
    else toast("Pushback is only available on the ground", "warn");
    this._updateSystemsBar();
  }
  toggleEcam() {
    const d = this.el.dock;
    const next = d.dataset.focus === "ecam" ? "flight" : "ecam";
    d.dataset.focus = next;
    this.root.dataset.dock = next;
    this.instruments.resize();
    haptic("light");
  }
  setCamera(mode) {
    if (!CAMERAS.includes(mode)) return;
    this.camera = mode;
    this.engine.setCameraMode(mode);
    this._updateCameraButtons();
    this._updateAtmosphereOverlay();
    this.audio.oneShot("click"); haptic("light");
    if (mode === "chase" || mode === "drone") {
      this.el.lookHint.classList.remove("hidden");
      clearTimeout(this.hintTimer);
      this.hintTimer = setTimeout(() => this.el.lookHint.classList.add("hidden"), 3200);
    } else this.el.lookHint.classList.add("hidden");
  }
  cycleCamera() { this.setCamera(CAMERAS[(CAMERAS.indexOf(this.camera) + 1) % CAMERAS.length]); }
  _updateCameraButtons() {
    qsa(".cam-btn", this.root).forEach((b) => b.classList.toggle("active", b.dataset.cam === this.camera));
  }
  _updateAtmosphereOverlay() {
    const wx = this.phase?.weather;
    const showRain = this.camera === "cockpit" && wx && wx.precip > 0.12;
    this.el.rain.classList.toggle("show", !!showRain);
    this.el.rain.style.opacity = showRain ? String(clamp(0.35 + wx.precip * 0.55, 0.3, 0.9)) : "0";
    this.el.rain.classList.toggle("snow", !!wx && wx.precipType === "snow");
  }

  /* ============================== performance overlay ============================== */
  applyPerfSetting() {
    const on = !!(state.settings && state.settings.perfOverlay);
    this.root.classList.toggle("perf-on", on);
    if (this.el.perfOverlay) this.el.perfOverlay.classList.toggle("hidden", !on);
    if (this.el.fps) this.el.fps.textContent = on ? (this.el.fps.textContent || "— FPS") : "";
    if (on) {
      this.perf.frames.length = 0;
      this.perf.lastSample = 0;
      this.engine.enablePerfProbe?.();
    } else {
      this.engine.disablePerfProbe?.();
    }
  }

  _perfFrame(dtRaw) {
    const p = this.perf;
    const ms = dtRaw * 1000;
    if (ms > 0 && ms < 10000) {
      p.frames.push(ms);
      if (p.frames.length > 2400) p.frames.splice(0, p.frames.length - 2400);
    }
    if (!(state.settings && state.settings.perfOverlay)) return;
    this.fpsAccum += dtRaw; this.fpsFrames++;
    if (this.fpsAccum >= 0.5) {
      const fps = Math.round(this.fpsFrames / this.fpsAccum);
      this.fpsAccum = 0; this.fpsFrames = 0;
      if (this.el.fps) this.el.fps.textContent = `${fps} FPS`;
    }
  }

  _perfUpdate(dtRaw) {
    if (!(state.settings && state.settings.perfOverlay) || !this.el.perfOverlay) return;
    const p = this.perf;
    p.lastSample += dtRaw;
    if (p.lastSample < 0.25) return;
    p.lastSample = 0;
    const frames = p.frames;
    if (!frames.length) return;
    const sum = frames.reduce((a, b) => a + b, 0);
    const fps = frames.length / (sum / 1000);
    const sorted = frames.slice().sort((a, b) => b - a);
    const nLow = Math.max(1, Math.floor(sorted.length * 0.01));
    const lowFps = 1000 / (sorted.slice(0, nLow).reduce((a, b) => a + b, 0) / nLow);
    const probe = this.engine.getPerfStats?.() || {};
    const jsMs = p.jsEma || 0;
    const cpuMs = jsMs + (probe.renderMs || 0);
    const gpuMs = probe.gpuMs != null ? probe.gpuMs : null;
    let memMb = null;
    try { if (performance.memory && performance.memory.usedJSHeapSize) memMb = performance.memory.usedJSHeapSize / 1048576; } catch { /* unavailable */ }
    const q = this.engine.quality || {};
    const set = (el, txt) => { if (el) el.textContent = txt; };
    set(this.el.perfFps, String(Math.round(fps)));
    set(this.el.perfLow, lowFps.toFixed(1));
    set(this.el.perfGpu, gpuMs != null ? `${gpuMs.toFixed(1)} ms` : "n/a");
    set(this.el.perfCpu, `${cpuMs.toFixed(1)} ms`);
    set(this.el.perfJs, `${jsMs.toFixed(1)} ms`);
    set(this.el.perfMem, memMb != null ? `${memMb.toFixed(0)} MB` : "n/a");
    set(this.el.perfTiles, String(probe.tiles ?? 0));
    set(this.el.perfCache, String(probe.tilesQueued ?? 0));
    set(this.el.perfRender, `${Math.round((q.resScale || 1) * 100)}% ${String(this.engine.qualityName || "").toUpperCase()}`);
    p.lastStats = {
      fps: Math.round(fps), lowFps: Number(lowFps.toFixed(1)), frames: frames.length,
      gpuMs: gpuMs != null ? Number(gpuMs.toFixed(2)) : null, gpuSupported: !!probe.gpuSupported,
      cpuMs: Number(cpuMs.toFixed(2)), jsMs: Number(jsMs.toFixed(2)), renderMs: Number((probe.renderMs || 0).toFixed(2)),
      memMb: memMb != null ? Math.round(memMb) : null, tiles: probe.tiles ?? 0, tilesCached: probe.tilesQueued ?? 0,
      quality: this.engine.qualityName || "", renderScale: q.resScale || 1, updatedAt: Date.now(),
    };
  }

  /* ============================== main loop ============================== */
  tick(dtRaw) {
    if (!this.active || !this.phase) return;
    const t0 = performance.now();
    this._perfFrame(dtRaw);
    if (this.frozen) this._tickFrozen(dtRaw); else this._tickLive(dtRaw);
    const jsMs = performance.now() - t0;
    this.perf.jsEma = this.perf.jsEma ? this.perf.jsEma * 0.88 + jsMs * 0.12 : jsMs;
    this._perfUpdate(dtRaw);
  }

  /** Static hold for scripted captures: no physics or input, camera and render stay live. */
  _tickFrozen(dtRaw) {
    const dt = Math.min(0.25, Math.max(0.001, dtRaw));
    const tl = this._tl || this.physics.getTelemetry();
    const ctl = this.physics.getControls();
    this.engine.updateAircraft(tl, ctl, 0);
    this.engine.updateCamera(tl, 0);
    this.hudAccum += dt;
    if (this.hudAccum >= 0.1) {
      this.hudAccum = 0;
      this._renderInstruments(tl);
      this._updateHud(tl, ctl);
    }
  }

  _tickLive(dtRaw) {
    const dt = Math.min(0.06, Math.max(0.001, dtRaw));
    if (this.replay.active) { this._tickReplay(dt); return; }
    if (this.paused) return;
    const ph = this.physics, ap = this.autopilot, ac = this.ctx.aircraft;
    let tl = ph.getTelemetry();
    if (tl.crashed) { this._handleCrash(tl); return; }

    // ── Inputs
    const ip = this.input;
    const rawRoll = clamp(ip.keyRoll + ip.btnRoll + ip.joyX + ip.tiltRoll, -1, 1);
    const rawPitch = clamp(ip.keyPitch + ip.btnPitch + ip.joyY + ip.tiltPitch, -1, 1);
    const rawYaw = clamp(ip.keyYaw + ip.rudder, -1, 1);
    const smooth = Math.min(1, dt * 10);
    ip.smoothRoll += (rawRoll - ip.smoothRoll) * smooth;
    ip.smoothPitch += (rawPitch - ip.smoothPitch) * smooth;
    ip.smoothYaw += (rawYaw - ip.smoothYaw) * Math.min(1, dt * 12);
    let manRoll = ip.smoothRoll, manPitch = ip.smoothPitch, manYaw = ip.smoothYaw;
    if (state.settings.invertPitch) manPitch = -manPitch;
    // Pilot override disconnects AP if sticks are moved significantly.
    if (ap.apOn && !ap.flareMode && (Math.abs(manRoll) > 0.4 || Math.abs(manPitch) > 0.4 || Math.abs(manYaw) > 0.5)) {
      ap.disengageAP("Pilot input");
      this.audio.oneShot("warn");
      toast("AP disconnected — pilot input", "warn", 1800);
    }
    // Autopilot computer step (may write throttle/modes).
    let apCmd = null;
    try { apCmd = ap.update(dt); } catch (err) { console.error("Autopilot step error", err); }
    this.apCmd = apCmd;

    // Throttle lever animation.
    if (!this.leverDrag) {
      if (ap.aThr) {
        const target = apCmd?.throttle ?? 0;
        this.lever += (target - this.lever) * Math.min(1, dt * 8);
        this.leverTarget = target;
      } else {
        const rate = 1.8;
        const d = this.leverTarget - this.lever;
        if (Math.abs(d) > 0.002) this.lever += Math.sign(d) * Math.min(Math.abs(d), rate * dt);
        this.lever = clamp(this.lever, -0.25, 1);
      }
    }
    this._renderThrottle(this.lever);
    const airborne = !tl.onGround;
    const manualThr = clamp(Math.max(0, this.lever), 0, 1);
    const revActive = this.lever < -0.02 && tl.onGround && tl.gsKt < 100;
    const ov = {
      pitch: clamp(manPitch, -1, 1), roll: clamp(manRoll, -1, 1), yaw: clamp(manYaw, -1, 1),
    };
    if (ap.aThr) {
      ov.throttle = clamp(apCmd?.throttle ?? ph.controls.throttle ?? 0, 0, 1);
      ov.reverse = false;
    } else {
      ov.throttle = revActive ? clamp(-this.lever * 3.2, 0.25, 0.9) : manualThr;
      ov.reverse = revActive && this.lever < -0.02;
    }
    if (apCmd) {
      if (ap.apOn) {
        if (apCmd.roll !== undefined) ov.roll = apCmd.roll;
        if (apCmd.pitch !== undefined) ov.pitch = apCmd.pitch;
        if (apCmd.yaw !== undefined) ov.yaw = apCmd.yaw;
        if (apCmd.throttle !== undefined && ap.aThr) ov.throttle = apCmd.throttle;
      }
    }
    // Sub-step physics for stability at low frame rates.
    const sub = dt > 0.034 ? 2 : 1;
    for (let i = 0; i < sub; i++) ph.step(dt / sub, ov);
    this._drainEvents();
    tl = ph.getTelemetry();
    this._tl = tl;
    this.time += dt;
    if (!tl.onGround) { this.flightTime += dt; if (tl.altFt > this.maxAltFt) this.maxAltFt = tl.altFt; }
    this._handlePhysicsEffects(tl, dt);

    // ── Engine/render sync
    const ctl = ph.getControls();
    this.engine.updateAircraft(tl, ctl, dt);
    this.engine.updateCamera(tl, dt);
    this.engine.updateTraffic(dt);
    this.traffic = this.engine.traffic.records || [];
    // Live clock refresh every 20 s.
    this.clockAccum += dt;
    if (this.clockAccum > 20) {
      this.clockAccum = 0;
      this.engine.updateClock(new Date(), this.phase.airport.lon, this.phase.weather, false, state.settings.timePreset);
    }
    // GPWS
    const callouts = this.gpws.update(tl, dt, { time: this.time, approach: !!(ap.appArmed || ap.gsCaptured || ap.flareMode) });
    for (const c of callouts) {
      this._showCallout(c.text);
      if (state.settings.speech) this.audio.speak(c.text, { interrupt: c.priority >= 4 });
    }
    // Replay snapshot
    this.snapAccum += dt;
    if (this.snapAccum >= 1 / 6) {
      this.snapAccum = 0;
      this.snapshots.push({ tl: this._cloneTl(tl), controls: { ...ctl }, t: this.time });
      if (this.snapshots.length > this.snapMax) this.snapshots.shift();
    }

    // ── HUD / instruments
    this.hudAccum += dt;
    if (this.hudAccum >= 1 / 20 || this.hudAccum === dt) {
      this.hudAccum = 0;
      this._renderInstruments(tl);
      this._updateHud(tl, ctl);
    }
    // Audio
    this.audio.update(tl, this._audioControls(ctl, ov), dt);

    // Landing completion
    if (tl.touchedDown && tl.onGround && !this.summaryShown && !tl.crashed) {
      const tdTime = this.touchdown?.time ?? ph.time;
      if ((tl.gsKt < 13 && ph.time - tdTime > 1.5) || (ph.time - tdTime > 34 && tl.gsKt < 35)) this._showLandingSummary(tl);
    }
  }

  _audioControls(ctl, ov) {
    return { ...ctl, throttle: ov.reverse ? -1 : ov.throttle, reverse: undefined };
  }

  _cloneTl(tl) {
    return { ...tl, n1: tl.n1 ? [...tl.n1] : [], egt: tl.egt ? [...tl.egt] : [], coords: tl.coords ? { ...tl.coords } : tl.coords };
  }

  _drainEvents() {
    const phEvents = this.physics.drainEvents();
    const apEvents = this.autopilot.drainEvents();
    for (const ev of phEvents) {
      switch (ev.type) {
        case "touchdown": {
          const td = this.physics.getState().lastTouchdown || ev;
          this.touchdown = td;
          this.audio.oneShot("touchdown");
          haptic(Math.abs(td.fpm || 0) > 260 ? "heavy" : "medium");
          const tl = this.physics.getTelemetry();
          this.engine.spawnTouchdownSmoke(tl);
          this._showCallout(`Touchdown ${Math.round(td.fpm || 0)} fpm`);
          break;
        }
        case "haptic": haptic(ev.style || "medium"); break;
        case "warning":
          this._showAlert(ev.text || ev.code, "warn", 2400);
          if (ev.code === "HARD_LANDING") this.audio.oneShot("warn");
          break;
        case "crash": {
          this.audio.oneShot("crash"); haptic("heavy");
          break;
        }
        case "config": haptic("light"); break;
        case "failure":
          this._showAlert(ev.text || "FAILURE", "warn", 3000);
          toast(ev.text || "Failure", "warn", 3200); haptic("warning"); this.audio.oneShot("warn");
          break;
        case "failuresCleared": toast("All failures cleared", "ok"); break;
        case "pushback": if (ev.active === false) toast("Pushback complete — set parking brake or start taxi", "info", 2600); break;
        case "flapJamWarn": case "gearStuckWarn": toast(ev.text || "System jammed", "warn"); break;
        default: break;
      }
    }
    for (const ev of apEvents) {
      switch (ev.type) {
        case "fma": if (ev.text) toast(ev.text, "info", 1700); break;
        case "apDisconnect": this.audio.oneShot("warn"); haptic("warning"); if (!/Pilot input/.test(ev.reason || "")) toast("AP disconnected: " + (ev.reason || ""), "warn", 2000); break;
        case "locCapture": this.audio.oneShot("autopilot"); break;
        case "gsCapture": this.audio.oneShot("autopilot"); break;
        case "retard": this.audio.oneShot("click"); break;
        default: break;
      }
    }
  }

  _handlePhysicsEffects(tl, dt) {
    // Stall warnings: aural + haptic stick shaker.
    if (tl.stallWarning) {
      if (this.time - this._lastStallTick > 0.32) {
        this._lastStallTick = this.time;
        this.audio.oneShot("stallTick");
        if (state.settings.haptics) Bridge.haptic("warning");
      }
      if (state.settings.speech && this.time - this._lastStallCall > 2.8) {
        this._lastStallCall = this.time;
        this.audio.speak("Stall", { interrupt: true });
        this.audio.oneShot("stallWarn");
      }
      this._showAlert("STALL — LOWER THE NOSE", "danger", 900);
    } else if (tl.overspeedWarning) {
      if (this.time - this._lastOverspeedCall > 1.4) {
        this._lastOverspeedCall = this.time;
        this.audio.oneShot("warn");
        if (state.settings.speech) this.audio.speak("Overspeed", { interrupt: true });
      }
      this._showAlert("OVERSPEED — REDUCE THRUST", "danger", 900);
    } else if (tl.vfeWarning) {
      this._showAlert("FLAP SPEED — RETRACT FLAPS", "warn", 900);
    } else if (this.el.alert.dataset.sticky !== "1") {
      // let toasts expire on their own
    }
    // Low speed hint during takeoff roll.
    if (tl.onGround && !this._lowSpeedHint && tl.gsKt > 20 && this.lever < 0.5 && (this.physics.getControls().throttle || 0) < 0.2 && this.time > 2) {
      if (this._slowHintAt == null) this._slowHintAt = this.time;
    }
  }

  _showCallout(text) {
    this.el.callout.textContent = text;
    this.el.callout.classList.add("show");
    clearTimeout(this.calloutTimer);
    this.calloutTimer = setTimeout(() => this.el.callout.classList.remove("show"), 1700);
  }

  _showAlert(text, kind = "warn", ms = 1800) {
    this.el.alert.textContent = text;
    this.el.alert.className = `alert-banner show ${kind}`;
    clearTimeout(this._alertTimer);
    this._alertTimer = setTimeout(() => { this.el.alert.classList.remove("show"); }, ms);
  }

  _renderInstruments(tl) {
    const ap = this.autopilot;
    const ctl = this.physics.getControls();
    const s = this.physics.getState();
    const flowPer = this.ctx.aircraft.engines.count * (this.ctx.aircraft.engines.bypass > 4 ? 0.4 : 0.24);
    const n1avg = tl.n1?.length ? tl.n1.reduce((a, b) => a + b, 0) / tl.n1.length : 0;
    const ff = Math.round(tl.onGround || n1avg < 0.05 ? 0 : flowPer * (260 + n1avg * 2300));
    const ctx = {
      fma: ap.getFMA(), ap, apCmd: this.apCmd, aircraft: this.ctx.aircraft, airport: this.phase.airport, runway: { ...this.runway, endIdent: this.phase.runwaySpec?.ident }, weather: this.phase.weather,
      ils: this.ils, route: ap.route, activeWaypoint: ap.activeWaypoint, traffic: this.engine.traffic.records || [],
      nearbyAirports: this.nearby || [], qnh: this.phase.weather.qnhHpa, runwayElevFt: this.phase.airport.elevM || (this.phase.airport.elevFt || 0) * 0.3048,
      controls: ctl, warnings: this._activeFailureLabels(), failures: s.systems, time: this.time, thrustLimit: this._thrustLimit(tl, ctl),
      gpwsPullUp: this.el.alert.classList.contains("show") && this.el.alert.classList.contains("danger"),
      destLabel: `DEST ${this.arr.icao} · ${this.ctx.routeNm ? Math.round(this.ctx.routeNm).toLocaleString("en-US") + " NM" : ""}`,
    };
    const extTl = { ...tl, fuelFlowKgH: ff };
    this.instruments.render(extTl, ctx);
  }

  _activeFailureLabels() {
    const s = this.physics?.getState();
    if (!s) return [];
    const out = [];
    if (s.engineHealth?.some((h) => h < 0.5)) out.push("ENGINE FAILURE");
    if (s.systems.gearStuck) out.push("GEAR STUCK");
    if (s.systems.flapJam) out.push("FLAP JAM");
    if (s.systems.hydraulicLeak) out.push("HYDRAULIC LEAK");
    if (s.systems.instruments < 0.5) out.push("DISPLAYS LOST");
    return out;
  }

  _thrustLimit(tl, ctl) {
    const ap = this.autopilot;
    if (this.lever < -0.02 && tl.onGround) return "REV";
    if (ap.aThr) return ap.retard ? "IDLE" : ap.speedMode === "MACH" ? `MACH ${ap.mcp.mach.toFixed(2)}` : `SPD ${ap.mcp.speedKt}`;
    if (this.lever > 0.96) return "TO/GA";
    if (this.lever > 0.86) return "FLX/MCT";
    if (this.lever > 0.72) return "CLB";
    if (this.lever < 0.06) return "IDLE";
    return "MAN";
  }

  _updateHud(tl, ctl) {
    const ap = this.autopilot, wx = this.phase.weather;
    // Chips
    const wind = formatWind(wx);
    this.el.wxChip.textContent = `${this.phase.airport.icao} · ${wx.source === "LIVE METAR" ? "LIVE" : "SIM"} ${wind} · ${Math.round(wx.tempC)}°C · Q${Math.round(wx.qnhHpa)}`;
    const tsrc = this.engine.traffic.source;
    this.el.trafficChip.textContent = tsrc === "OpenSky LIVE" ? `ADS-B LIVE · ${this.engine.traffic.records.length}` : tsrc === "Local AI" ? `AI TRAFFIC · ${this.engine.traffic.records.length}` : "TRAFFIC OFF";
    this.el.trafficChip.classList.toggle("live", tsrc === "OpenSky LIVE");
    // Systems bar
    this._updateSystemsBar();
    // MCP panel
    if (!this.el.mcp.classList.contains("hidden")) this._updateMcpPanel();
    // Throttle limit label
    this.el.thrLimit.textContent = this._thrustLimit(tl, ctl);
    // Touchdown brake hint
    if (tl.touchedDown && tl.onGround && tl.gsKt > 25 && !this.summaryShown && !this._hintBrakeShown) {
      this._hintBrakeShown = true;
      toast("Use wheel brakes / autobrake to slow down and finish the flight", "info", 3200);
    }
    if (!tl.touchedDown) this._hintBrakeShown = false;
  }

  _updateSystemsBar() {
    if (!this.physics) return;
    const c = this.physics.getControls();
    const s = this.physics.getState();
    const gearLocked = s.gearPos > 0.92;
    const gearMoving = s.gearPos > 0.02 && !gearLocked;
    this.el.gear.querySelector("b").textContent = gearLocked ? "DOWN" : gearMoving ? "TRANSIT" : "UP";
    this.el.gear.classList.toggle("on", gearLocked);
    this.el.gear.classList.toggle("moving", gearMoving);
    this.el.gear.classList.toggle("up", !c.gearDown && !gearMoving);
    this.el.flapsVal.textContent = this.ctx.aircraft.flapSettings[c.flapsIndex || 0]?.label || "0";
    const armed = !!c.spoilersArmed, deployed = (c.spoilers || 0) > 0.04;
    this.el.spoilerArm.querySelector("b").textContent = deployed ? "DEPLOYED" : armed ? "ARMED" : "STOWED";
    this.el.spoilerArm.classList.toggle("on", armed || deployed);
    this.el.spoilerDeploy.classList.toggle("on", deployed);
    this.el.autoBrake.querySelector("b").textContent = c.autobrake ? (c.autobrake === 4 ? "MAX" : String(c.autobrake)) : "OFF";
    this.el.autoBrake.classList.toggle("on", !!c.autobrake);
    this.el.parkBrake.classList.toggle("on", !!c.parkingBrake);
    this.el.pushback.classList.toggle("on", !!s.pushback);
    this.el.pushback.disabled = !(s.onGround && !s.crashed);
  }

  _updateMcpPanel() {
    const ap = this.autopilot;
    if (!ap) return;
    const set = (sel, v) => { const el = qs(sel); if (el) el.textContent = v; };
    const cls = (sel, on) => { const el = qs(sel); if (el) el.classList.toggle("on", !!on); };
    set("#mcp-spd-val", ap.speedMode === "MACH" ? ap.mcp.mach.toFixed(2) : String(ap.mcp.speedKt));
    set("#mcp-hdg-val", String(Math.round(ap.mcp.hdgDeg)).padStart(3, "0") + "°");
    set("#mcp-alt-val", ap.mcp.altFt.toLocaleString("en-US"));
    set("#mcp-vs-val", `${ap.mcp.vsFpm >= 0 ? "+" : ""}${ap.mcp.vsFpm}`);
    cls("#mcp-spdmode", ap.speedMode === "MACH");
    set("#mcp-ap", ap.apOn ? "AP1 ON" : "AP1");
    cls("#mcp-ap", ap.apOn); cls("#mcp-athr", ap.aThr);
    cls("#mcp-lnav", ap.apOn && ap.lateralMode === "LNAV");
    cls("#mcp-hdg-mode", ap.apOn && ap.lateralMode === "HDG");
    cls("#mcp-vnav", ap.apOn && ap.verticalMode === "VNAV");
    cls("#mcp-alt-hold", ap.apOn && ap.verticalMode === "ALT");
    cls("#mcp-vs-mode", ap.apOn && ap.verticalMode === "VS");
    cls("#mcp-app", ap.appArmed || ap.locCaptured || ap.gsCaptured);
    const statusEl = qs("#mcp-status");
    if (statusEl) statusEl.textContent = `${ap.getFMA().status}${ap.appArmed ? (ap.locCaptured ? (ap.gsCaptured ? (ap.flareMode ? " · FLARE" : " · G/S") : " · LOC") : " · ARMED") : ""}`;
  }

  /* ============================== crash / landing ============================== */
  _handleCrash(tl) {
    if (this.crashShown) return;
    this.crashShown = true;
    this.paused = true;
    this.audio.setActive(false);
    haptic("heavy");
    const reason = tl.crashReason || "Crash";
    const m = openModal(`
      <div class="summary-modal crash-modal">
        <div class="summary-kicker">FLIGHT ENDED</div>
        <h2 class="summary-title danger">Crash</h2>
        <p class="summary-reason">${esc(reason)}</p>
        <div class="summary-stats">
          <div><span>Aircraft</span><b>${esc(this.ctx.aircraft.name)}</b></div>
          <div><span>Airport</span><b>${esc(this.phase.airport.icao)} · RWY ${esc(this.phase.runwaySpec?.ident || "")}</b></div>
          <div><span>Phase</span><b>${esc(this.phase.mode)}</b></div>
          <div><span>Vertical speed</span><b>${Math.round(tl.vsFpm || 0)} fpm</b></div>
        </div>
        <div class="summary-actions">
          <button class="btn primary" id="crash-retry">Restart phase</button>
          <button class="btn" id="crash-final">Reposition 10 NM final</button>
          <button class="btn ghost" id="crash-menu">Main menu</button>
        </div>
      </div>`, { dismissible: false, className: "summary-backdrop" });
    qs("#crash-retry", m.el).addEventListener("click", () => { m.close(true); this.restartPhase(); });
    qs("#crash-final", m.el).addEventListener("click", () => { m.close(true); this.reposition("final10"); });
    qs("#crash-menu", m.el).addEventListener("click", () => { m.close(true); this.app.exitFlight("menu"); });
  }

  _showLandingSummary(tl) {
    if (this.summaryShown || !this.active) return;
    this.summaryShown = true;
    this.paused = true;
    this.audio.setActive(false);
    const td = this.touchdown || this.physics.getState().lastTouchdown || { fpm: 0, bankDeg: 0, centerlineM: 0 };
    const fpm = Math.round(td.fpm || 0);
    const rating = td.rating ? { rating: td.rating, stars: td.stars ?? rateLanding(fpm, td.bankDeg || 0, td.centerlineM || 0).stars, score: td.score ?? rateLanding(fpm, td.bankDeg || 0, td.centerlineM || 0).score } : rateLanding(fpm, td.bankDeg || 0, td.centerlineM || 0);
    const dur = this.flightTime || this.physics.time;
    const entry = {
      dep: this.dep.icao, arr: this.phase.airport.icao, aircraft: this.ctx.aircraft.name, aircraftId: this.ctx.aircraft.id,
      livery: this.ctx.livery.name, mode: this.phase.mode, runway: this.phase.runwaySpec?.ident || "",
      fpm, rating: rating.rating, stars: rating.stars, score: rating.score, centerlineM: Math.round(td.centerlineM || 0),
      bankDeg: Math.round(td.bankDeg || 0), durationSec: Math.round(dur), maxAltFt: Math.round(this.maxAltFt || 0),
      routeNm: this.ctx.routeNm || null, points: Math.max(0, Math.round((rating.score || 0) * 10)),
    };
    addLogbookEntry(entry);
    const stars = "★".repeat(Math.max(0, Math.min(5, rating.stars || 0))) + "☆".repeat(Math.max(0, 5 - (rating.stars || 0)));
    const ratingClass = rating.rating === "Butter" ? "butter" : rating.rating === "Smooth" ? "smooth" : rating.rating === "Firm" ? "firm" : "hard";
    const m = openModal(`
      <div class="summary-modal">
        <div class="summary-kicker">TOUCHDOWN · ${esc(this.phase.airport.icao)} RWY ${esc(this.phase.runwaySpec?.ident || "")}</div>
        <h2 class="summary-title ${ratingClass}">${esc(rating.rating)}</h2>
        <div class="summary-stars">${stars}</div>
        <div class="summary-fpm"><b>${fpm}</b><span>ft/min</span></div>
        <div class="summary-stats">
          <div><span>Route</span><b>${esc(this.dep.icao)} → ${esc(this.phase.airport.icao)}</b></div>
          <div><span>Aircraft</span><b>${esc(this.ctx.aircraft.name)}</b></div>
          <div><span>Livery</span><b>${esc(this.ctx.livery.name)}</b></div>
          <div><span>Flight time</span><b>${formatDuration(dur / 60)}</b></div>
          <div><span>Max altitude</span><b>${Math.round(this.maxAltFt).toLocaleString("en-US")} ft</b></div>
          <div><span>Centerline offset</span><b>${Math.round(td.centerlineM || 0)} m</b></div>
          <div><span>Touchdown bank</span><b>${Math.round(td.bankDeg || 0)}°</b></div>
          <div><span>Score</span><b>${rating.score}/100 · +${entry.points} pts</b></div>
        </div>
        <div class="summary-actions">
          <button class="btn primary" id="ls-again">Fly again</button>
          <button class="btn" id="ls-log">Logbook</button>
          <button class="btn ghost" id="ls-menu">Done</button>
        </div>
      </div>`, { dismissible: false, className: "summary-backdrop" });
    this.audio.oneShot("chime");
    qs("#ls-again", m.el).addEventListener("click", () => { m.close(true); this.restartPhase(); });
    qs("#ls-log", m.el).addEventListener("click", () => { m.close(true); this.app.exitFlight("logbook"); });
    qs("#ls-menu", m.el).addEventListener("click", () => { m.close(true); this.app.exitFlight("menu"); });
  }

  /* ============================== pause / replay / reposition ============================== */
  openPause() {
    if (!this.active || !this.phase || this.summaryShown || this.crashShown) return;
    if (this.replay.active) this.stopReplay();
    this.paused = true;
    this.audio.setActive(false);
    this.audio.stopSpeaking?.();
    Bridge.stopSpeaking();
    const ph = this.physics, ap = this.autopilot;
    const s = ph.getState(), c = ph.getControls();
    const ac = this.ctx.aircraft;
    const fuelPct = Math.round((s.fuelKg / ac.fuelCapacityKg) * 100), payPct = Math.round((s.payloadKg / ac.maxPayloadKg) * 100);
    const replaySec = Math.round(this.snapshots.length / 6);
    const m = openModal(`
      <div class="pause-modal">
        <div class="pause-head">
          <div><div class="summary-kicker">PAUSED · ${esc(this.phase.mode === "runway" ? "TAKEOFF" : this.phase.mode === "gate" ? "AT GATE" : "FINAL APPROACH")}</div>
          <h2>${esc(this.dep.icao)} → ${esc(this.arr.icao)}</h2>
          <p>${esc(ac.name)} · ${esc(this.ctx.livery.name)} · RWY ${esc(this.phase.runwaySpec?.ident || "")}</p></div>
          <button class="icon-btn" id="pause-x" aria-label="Resume">✕</button>
        </div>
        <div class="pause-actions">
          <button class="btn primary" id="pause-resume">Resume flight</button>
          <button class="btn" id="pause-restart">Restart phase</button>
          <button class="btn" id="pause-replay" ${replaySec < 2 ? "disabled" : ""}>Instant replay · ${replaySec}s</button>
          <button class="btn ghost" id="pause-exit">Exit to menu</button>
        </div>
        <div class="pause-grid">
          <section class="pause-card">
            <h3>Reposition</h3>
            <div class="btn-grid">
              <button class="btn small" data-repo="final10">10 NM final</button>
              <button class="btn small" data-repo="final3">3 NM final</button>
              <button class="btn small" data-repo="runway">On runway</button>
              <button class="btn small" data-repo="gate">At gate</button>
            </div>
            <p class="hint">Final approaches use ${esc(this.arr.icao)}. Runway & gate start from ${esc(this.dep.icao)}.</p>
          </section>
          <section class="pause-card">
            <h3>Fuel & payload</h3>
            <label class="slider-row"><span>Fuel <b id="load-fuel-val">${fuelPct}%</b></span><input id="load-fuel" type="range" min="5" max="100" step="1" value="${fuelPct}"></label>
            <label class="slider-row"><span>Payload <b id="load-pay-val">${payPct}%</b></span><input id="load-pay" type="range" min="0" max="100" step="1" value="${payPct}"></label>
            <div class="load-summary" id="load-summary"></div>
            <button class="btn small accent" id="load-apply">Apply load</button>
          </section>
          <section class="pause-card">
            <h3>Failures</h3>
            <div class="btn-grid">
              ${FAILURES.map((f) => `<button class="btn small danger" data-fail="${f.id}">${f.label}</button>`).join("")}
              <button class="btn small" id="fail-clear">Clear all</button>
            </div>
          </section>
          <section class="pause-card">
            <h3>Live WX · ${esc(this.phase.airport.icao)}</h3>
            <p class="metar-raw">${esc(this.phase.weather.rawMetar || "")}</p>
            <p class="hint">${this.phase.weather.source === "LIVE METAR" ? "Live NOAA Aviation Weather Center data" : "Simulated (offline)"} · ${esc(this.phase.weather.weatherLabel || "")} · vis ${Number(this.phase.weather.visibilityKm || 10).toFixed(1)} km</p>
            <div class="mcp-mini">HDG ${String(Math.round(ap.mcp.hdgDeg)).padStart(3, "0")}° · ALT ${ap.mcp.altFt.toLocaleString("en-US")} ft · ${ap.getFMA().status}</div>
          </section>
        </div>
      </div>`, { dismissible: false, className: "pause-backdrop", onClose: () => { if (this.active && !this.replay.active && !this.summaryShown && !this.crashShown && !this.crashedPending) this._resumeFromPause(); } });
    const e = m.el;
    qs("#pause-resume", e).addEventListener("click", () => m.close());
    qs("#pause-x", e).addEventListener("click", () => m.close());
    qs("#pause-restart", e).addEventListener("click", () => { m.close(true); this.restartPhase(); });
    qs("#pause-exit", e).addEventListener("click", () => { m.close(true); this.app.exitFlight("menu"); });
    qs("#pause-replay", e).addEventListener("click", () => { m.close(true); this.startReplay(); });
    qsa("[data-repo]", e).forEach((b) => b.addEventListener("click", () => { m.close(true); this.reposition(b.dataset.repo); }));
    qsa("[data-fail]", e).forEach((b) => b.addEventListener("click", () => {
      ph.fireFailure(b.dataset.fail);
      b.classList.add("used");
      haptic("warning"); this.audio.oneShot("warn");
      const failEvents = ph.drainEvents();
      for (const ev of failEvents) if (ev.type === "failure") toast(ev.text || "Failure", "warn", 2800);
      this._updateMcpPanel();
    }));
    qs("#fail-clear", e).addEventListener("click", () => { ph.clearFailures(); ph.drainEvents(); qsa("[data-fail]", e).forEach((b) => b.classList.remove("used")); toast("All failures cleared", "ok"); });
    const fuelInput = qs("#load-fuel", e), payInput = qs("#load-pay", e);
    const updateLoad = () => {
      const f = Math.round(ac.fuelCapacityKg * Number(fuelInput.value) / 100), p = Math.round(ac.maxPayloadKg * Number(payInput.value) / 100);
      qs("#load-fuel-val", e).textContent = `${fuelInput.value}% · ${(f / 1000).toFixed(1)} t`;
      qs("#load-pay-val", e).textContent = `${payInput.value}% · ${(p / 1000).toFixed(1)} t`;
      const gw = ac.oewKg + p + f;
      qs("#load-summary", e).innerHTML = `GW <b>${(gw / 1000).toFixed(1)} t</b> ${gw > ac.mtowKg ? '<span class="warn-txt">over MTOW</span>' : `<span class="ok-txt">below MTOW ${(ac.mtowKg / 1000).toFixed(0)} t</span>`}`;
    };
    fuelInput.addEventListener("input", updateLoad); payInput.addEventListener("input", updateLoad); updateLoad();
    qs("#load-apply", e).addEventListener("click", () => {
      const f = Math.round(ac.fuelCapacityKg * Number(fuelInput.value) / 100), p = Math.round(ac.maxPayloadKg * Number(payInput.value) / 100);
      if (ac.oewKg + p + f > ac.mtowKg + 1) { toast("Load exceeds MTOW — reduce fuel or payload", "warn"); return; }
      s.fuelKg = f; s.payloadKg = p; s.massKg = ac.oewKg + p + f; ph.config.fuelKg = f; ph.config.payloadKg = p;
      toast(`Load applied · GW ${((ac.oewKg + p + f) / 1000).toFixed(1)} t`, "ok");
      updateLoad();
    });
  }

  _resumeFromPause() {
    if (!this.active) return;
    this.paused = false;
    this.audio.setActive(true);
    this.audio.resume?.();
    this._lastFrame = 0;
  }

  restartPhase() {
    if (!this.phase) return;
    this._reload(this.phase.mode);
  }
  reposition(mode) {
    if (!this.phase) return;
    this._reload(mode);
  }
  async _reload(mode) {
    const token = ++this.token;
    this.paused = false; this.active = true;
    this.app.setLoading(true, mode.startsWith("final") ? `Repositioning on final to ${this.arr.icao}…` : `Repositioning at ${this.dep.icao}…`);
    try {
      await this._loadPhase(mode, token);
      if (token === this.token) { this.audio.setActive(true); this.audio.resume?.(); }
    } catch (err) {
      console.error("Reposition failed", err);
      toast("Could not reposition: " + (err?.message || err), "error");
    } finally { if (token === this.token) this.app.setLoading(false); }
  }

  startReplay() {
    if (!this.snapshots.length) { toast("Not enough flight data yet for a replay", "info"); return; }
    this.replay.active = true; this.replay.frames = this.snapshots.slice(); this.replay.idx = 0; this.replay.acc = 0; this.replay.hold = 0;
    this.el.replayBanner.classList.remove("hidden");
    this.audio.setActive(false);
    Bridge.stopSpeaking();
    this.paused = false;
    if (this.camera === "cockpit" || this.camera === "tower") this.setCamera("chase");
  }
  stopReplay() {
    if (!this.replay.active) return;
    this.replay.active = false;
    this.el.replayBanner.classList.add("hidden");
    this.audio.setActive(true);
    const tl = this.physics.getTelemetry();
    this.engine.updateAircraft(tl, this.physics.getControls(), 0.016);
    this.engine.updateCamera(tl, 0.016);
  }
  _tickReplay(dt) {
    const r = this.replay;
    if (!r.frames.length) { this.stopReplay(); return; }
    const fps = 8;
    r.acc += dt;
    const advance = Math.floor(r.acc * fps);
    if (advance > 0) {
      r.acc -= advance / fps;
      r.idx = Math.min(r.frames.length - 1, r.idx + advance);
      if (r.idx >= r.frames.length - 1) { r.hold += advance / fps; if (r.hold > 1.0) { this.stopReplay(); return; } }
    }
    const snap = r.frames[r.idx];
    this.engine.updateAircraft(snap.tl, snap.controls, dt);
    this.engine.updateCamera(snap.tl, dt);
    this.el.replayTime.textContent = `${(r.idx / fps).toFixed(1)} / ${(r.frames.length / fps).toFixed(1)}s`;
    // HUD shows snapshot telemetry for instruments.
    this._replayHudAccum = (this._replayHudAccum || 0) + dt;
    if (this._replayHudAccum > 0.05) {
      this._replayHudAccum = 0;
      const oldTl = this._tl; this._tl = snap.tl;
      const oldControls = this.physics.controls;
      // Instruments read controls from physics.controls; temporarily show snapshot config.
      const merged = { ...oldControls, ...snap.controls };
      const prev = this.physics.controls;
      this.physics.controls = merged;
      try { this._renderInstruments(snap.tl); } finally { this.physics.controls = prev; }
      this._tl = oldTl;
    }
  }

  /* ============================== stop ============================== */
  stop() {
    this.token++;
    this.active = false; this.paused = false;
    if (this.replay.active) this.stopReplay();
    this.audio.setActive(false);
    Bridge.stopSpeaking();
    clearTimeout(this.calloutTimer); clearTimeout(this.hintTimer); clearTimeout(this._alertTimer);
    this.el.alert.classList.remove("show");
    this.el.mcp.classList.add("hidden");
    this.el.replayBanner.classList.add("hidden");
    this.frozen = false;
    this.root.classList.remove("perf-on");
    this.engine.disablePerfProbe?.();
    const ph = this.physics;
    if (ph && ph.state) { ph.controls.throttle = 0; ph.controls.reverse = false; }
    closeModal(true);
  }
}
