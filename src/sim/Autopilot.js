/**
 * RMFS Autopilot / Flight Guidance Computer.
 * Modes: AP master, A/THR (SPD or MACH), HDG, LNAV, LOC, ALT, VS, VNAV and full ILS APP (LOC + G/S + flare + rollout).
 */
import { clamp, wrap180, wrap360, deg, rad, atmosphere, v3 } from "./math.js";

export class Autopilot {
  constructor(physics) {
    this.physics = physics;
    this.aircraft = physics.aircraft;
    this.runway = physics.runway;
    this.apOn = false;
    this.aThr = false;
    this.speedMode = "SPD";
    this.lateralMode = "HDG"; // HDG | LNAV | LOC
    this.verticalMode = "ALT"; // ALT | VS | VNAV | GS | FLARE
    this.appArmed = false;
    this.locCaptured = false;
    this.gsCaptured = false;
    this.flareMode = false;
    this.retard = false;
    this.flareTime = 0;
    this.flareEntryPitch = 0;
    this.autolandArmed = false;
    this.route = [];
    this.activeWaypoint = 0;
    this.mcp = {
      speedKt: 250, mach: 0.82, hdgDeg: physics.runway.headingDeg,
      altFt: 10000, vsFpm: 1500,
    };
    this.events = [];
    // Flight-guidance tuning constants (exposed so the procedural test-suite can verify stability).
    this.tune = {
      gsPitch: 0.0042, gsInt: 0.00032, gsElevP: 0.16, gsElevD: 0.04,
      flarePitch: 0.007, flareInt: 0.0006, flareElevP: 0.19, flareElevD: 0.04,
      flareAdd: 4.8, flareTau: 4.5, flareVsK: 0.0005, flareVsClamp: 1.8,
      flareAglStart: 65, flareGain: 5.6, flareBias: 95, flareMinVS: 115, flareMaxVS: 620,
      retardAgl: 26, retireFlareTime: 8.0,
      locCross: 0.16, locRate: 2.8, locIntGain: 0.022,
    };
    this._resetControllers();
  }

  _resetControllers() {
    this.rollInt = 0;
    this.vsInt = 0;
    this.spdInt = 0;
    this.locInt = 0;
    this.lastVS = 0;
    this.lastAlt = 0;
    this.lastTargetVS = 0;
    this._spdInit = false;
    this._gsIntegrator = 0;
    this._prevMode = "";
  }

  _emit(type, data = {}) { this.events.push({ type, t: this.physics.time, ...data }); }
  drainEvents() { const e = this.events; this.events = []; return e; }

  // ─────────────────────────── mode control API ───────────────────────────
  setRoute(waypoints) {
    this.route = waypoints || [];
    this.activeWaypoint = 0;
  }

  engageAP() {
    const s = this.physics.getState();
    if (s.onGround && !this.gsCaptured) return false;
    this.apOn = true;
    this._emit("fma", { text: "AUTOPILOT ON" });
    return true;
  }

  disengageAP(reason = "Pilot input") {
    if (!this.apOn) return;
    this.apOn = false;
    this.flareMode = false;
    this.retard = false;
    if (reason !== "silent") this._emit("apDisconnect", { reason });
  }

  toggleAP() {
    if (this.apOn) this.disengageAP("AP button");
    else this.engageAP();
    return this.apOn;
  }

  toggleAThr() {
    const s = this.physics.getState();
    if (s.onGround) { this.aThr = false; return false; }
    this.aThr = !this.aThr;
    if (this.aThr) this.speedMode = this.speedMode === "MACH" && s.altM * 3.28084 < 18000 ? "SPD" : this.speedMode;
    this._emit("fma", { text: this.aThr ? "A/THR ON" : "A/THR OFF" });
    return this.aThr;
  }

  selectLateral(mode) {
    if (!["HDG", "LNAV"].includes(mode)) return;
    if (!this.apOn) this.engageAP();
    this.appArmed = false;
    this.locCaptured = false;
    this.lateralMode = mode;
    this.rollInt = 0;
    this._emit("fma", { text: mode === "HDG" ? "HDG SELECTED" : "LNAV ENGAGED" });
  }

  selectVertical(mode) {
    if (!["ALT", "VS", "VNAV"].includes(mode)) return;
    if (!this.apOn) this.engageAP();
    this.appArmed = false;
    this.gsCaptured = false;
    this.flareMode = false;
    this.verticalMode = mode;
    this.vsInt = 0;
    this._emit("fma", { text: mode === "ALT" ? "ALT HOLD" : mode === "VS" ? "VERTICAL SPEED" : "VNAV PATH" });
  }

  setSpeedMode(mode) {
    if (mode === "MACH" || mode === "SPD") this.speedMode = mode;
    else this.speedMode = this.speedMode === "SPD" ? "MACH" : "SPD";
    if (!this.aThr && !this.physics.getState().onGround) this.aThr = true;
  }

  setSpeed(kt) {
    this.mcp.speedKt = clamp(Math.round(kt), 100, 380);
    if (!this.aThr && !this.physics.getState().onGround) this.aThr = true;
    this.speedMode = "SPD";
  }
  setMach(m) {
    this.mcp.mach = clamp(Number(m) || 0.82, 0.5, 0.9);
    this.speedMode = "MACH";
  }
  setHeading(deg) {
    this.mcp.hdgDeg = wrap360(Math.round(deg));
    this.lateralMode = "HDG";
    this.appArmed = false; this.locCaptured = false;
  }
  setAltitude(ft) {
    this.mcp.altFt = clamp(Math.round(ft), 0, 45000);
    this.verticalMode = "ALT"; this.appArmed = false; this.gsCaptured = false;
  }
  setVS(fpm) {
    this.mcp.vsFpm = clamp(Math.round(fpm / 100) * 100, -6000, 6000);
    this.verticalMode = "VS"; this.appArmed = false; this.gsCaptured = false;
    this.vsInt = 0;
  }

  armApproach() {
    const s = this.physics.getState();
    if (s.onGround) return false;
    this.appArmed = true;
    this.autolandArmed = true;
    this.locCaptured = false;
    this.gsCaptured = false;
    this.flareMode = false;
    this.retard = false;
    this.verticalMode = this.verticalMode === "GS" ? "ALT" : this.verticalMode;
    if (!this.apOn) this.engageAP();
    if (!this.aThr) { this.aThr = true; this.speedMode = "SPD"; }
    this._emit("fma", { text: "APP ARMED — LOC + G/S" });
    return true;
  }

  /** Initialise guidance for a takeoff roll. */
  configureForTakeoff() {
    this.apOn = false;
    this.aThr = false;
    this.appArmed = false;
    this.locCaptured = false;
    this.gsCaptured = false;
    this.flareMode = false;
    this.retard = false;
    this.autolandArmed = false;
    this.lateralMode = "HDG";
    this.verticalMode = "ALT";
    this.mcp.hdgDeg = wrap360(this.runway.headingDeg);
    this.mcp.altFt = 10000;
    this.mcp.vsFpm = 1800;
    this.mcp.speedKt = 250;
    this._resetControllers();
  }

  /** Initialise guidance for a final approach. */
  configureForApproach(speedKt) {
    this.mcp.speedKt = Math.round(speedKt);
    this.mcp.hdgDeg = wrap360(this.runway.headingDeg);
    this.mcp.altFt = Math.round(this.physics.getTelemetry().altFt / 100) * 100;
    this.speedMode = "SPD";
    this.apOn = true;
    this.aThr = true;
    this._resetControllers();
    this.armApproach();
  }

  // ─────────────────────────── approach geometry ───────────────────────────
  _gsErrorFt(tl) {
    const r = this.runway;
    const c = tl.coords;
    const dmeM = Math.max(0, c.dme);
    const slopeFt = dmeM * Math.tan(rad(3)) * 3.280839895;
    const gsAltFt = r.elevM * 3.280839895 + slopeFt + 50;
    return tl.altFt - gsAltFt;
  }

  _updateApproachCapture(tl, dt) {
    const c = tl.coords;
    const hdgErr = Math.abs(wrap180(this.runway.headingDeg - tl.headingDeg));
    if (!this.locCaptured) {
      const canLoc = c.dme > -500 && c.dme < 42 * 1852 && Math.abs(c.cross) < 2800 && hdgErr < 55;
      if (canLoc) {
        this.locCaptured = true;
        this.lateralMode = "LOC";
        this.rollInt = 0;
        this.locInt = 0;
        this._emit("locCapture", { ident: this.runway.endIdent });
        this._emit("fma", { text: "LOC CAPTURED" });
      }
    }
    if (this.locCaptured && !this.gsCaptured) {
      const gsErr = this._gsErrorFt(tl);
      const dmeNm = c.dme / 1852;
      const canGs = dmeNm > 0.15 && dmeNm < 45 && gsErr > -1600 && gsErr < 1300;
      if (canGs) {
        this.gsCaptured = true;
        this.verticalMode = "GS";
        this.vsInt = 0;
        this._emit("gsCapture", { ident: this.runway.endIdent });
        this._emit("fma", { text: "G/S CAPTURED — AUTOLAND" });
      }
    }
  }

  _targetIas(tl) {
    if (this.speedMode === "MACH") {
      const s = this.physics.getState();
      const altM = Math.max(0, tl.altM);
      const atm = atmosphere(altM);
      const tas = this.mcp.mach * atm.a;
      return tas * Math.sqrt(atm.rho / 1.225) * 1.943844; // IAS in knots
    }
    return this.mcp.speedKt;
  }

  _lnavBearing(tl) {
    if (!this.route.length) return this.mcp.hdgDeg;
    let wp = this.route[this.activeWaypoint];
    if (!wp) return this.mcp.hdgDeg;
    const d = v3.len([0, 0, 0]);
    const lat1 = rad(tl.lat), lat2 = rad(wp.lat), dLon = rad(wp.lon - tl.lon);
    const y = Math.sin(dLon) * Math.cos(lat2);
    const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
    const brg = wrap360(deg(Math.atan2(y, x)));
    // Advance waypoint if within 1.2 NM
    const dLat = (wp.lat - tl.lat) * 111320;
    const dLonM = (wp.lon - tl.lon) * 111320 * Math.cos(lat1);
    if (Math.hypot(dLat, dLonM) < 2200 && this.activeWaypoint < this.route.length - 1) {
      this.activeWaypoint += 1;
      this._emit("waypoint", { index: this.activeWaypoint, name: this.route[this.activeWaypoint].name });
    }
    return brg;
  }

  // ─────────────────────────── main update ───────────────────────────
  /** Compute control inputs for the physics step. Returns null when no control is driven. */
  update(dt) {
    const physics = this.physics;
    const s = physics.getState();
    const tl = physics.getTelemetry();
    const ac = this.aircraft, r = this.runway;
    if (s.crashed) return null;
    const out = {};

    // Ground: autoland rollout (auto-brake + centreline tracking)
    if (s.onGround) {
      if (this.gsCaptured && this.apOn) {
        const right = [-r.dirE, r.dirN];
        const latSpeed = v3.dot([s.vel[0], s.vel[1], 0], [right[0], right[1], 0]);
        const hdgErr = wrap180(r.headingDeg - tl.headingDeg);
        const yaw = clamp(-tl.coords.cross * 0.05 - latSpeed * 0.55 + hdgErr * 0.09, -1, 1);
        out.pitch = 0; out.roll = 0; out.yaw = tl.gsKt > 2 ? yaw : 0; out.throttle = 0;
        physics.controls.throttle = 0;
        if (!this.retard) {
          this.retard = true;
          this._emit("fma", { text: "RETARD — AUTOLAND ROLLOUT" });
        }
        return out;
      }
      return null;
    }

    // Approach capture logic
    if (this.appArmed) this._updateApproachCapture(tl, dt);

    // ── Autothrottle ──
    let throttleCmd = physics.controls.throttle;
    const isFlare = this.verticalMode === "FLARE" && this.gsCaptured;
    const inRetard = this.retard || (isFlare && (tl.aglFt < this.tune.retardAgl || this.flareTime > this.tune.retireFlareTime));
    if (this.aThr) {
      if (inRetard) {
        throttleCmd = 0;
        physics.controls.throttle = 0;
        out.throttle = 0;
        if (!this.retard) {
          this.retard = true;
          this._emit("fma", { text: "RETARD" });
          this._emit("retard", {});
        }
      } else {
        const target = this._targetIas(tl);
        const err = target - tl.iasKt;
        if (!this._spdInit) { this.spdInt = 0; this._spdInit = true; }
        const base = 0.3 + clamp((target - 140) / 400, -0.06, 0.12);
        let cmd = base + err * 0.042 + this.spdInt * 0.004;
        // Anti-windup
        if (!((cmd >= 1 && err > 0) || (cmd <= 0 && err < 0))) {
          this.spdInt = clamp(this.spdInt + err * dt, -2500, 2500);
        }
        cmd = base + err * 0.042 + this.spdInt * 0.004;
        // Low-speed protection floor
        if (tl.iasKt < target - 18) cmd = Math.max(cmd, 0.85);
        throttleCmd = clamp(cmd, 0, 1);
        physics.controls.throttle = throttleCmd;
      }
    }
    if (this.aThr && !inRetard) out.throttle = throttleCmd;

    if (!this.apOn) return Object.keys(out).length ? out : null;

    // ── Lateral guidance ──
    let targetHeading = this.mcp.hdgDeg;
    let locMode = false;
    if (this.lateralMode === "LNAV") {
      targetHeading = this._lnavBearing(tl);
    } else if (this.lateralMode === "LOC" && this.locCaptured) {
      locMode = true;
      const c = tl.coords;
      const right = [-r.dirE, r.dirN];
      const crossRate = s.vel[0] * right[0] + s.vel[1] * right[1];
      // Cross-track integral removes the steady crab offset in a crosswind.
      this.locInt = clamp(this.locInt + c.cross * dt, -450, 450);
      const offsetDeg = clamp(-(c.cross * this.tune.locCross + crossRate * this.tune.locRate + this.locInt * this.tune.locIntGain), -30, 30);
      targetHeading = wrap360(r.headingDeg + offsetDeg);
    }
    const hdgErr = wrap180(targetHeading - tl.headingDeg);
    const maxBank = locMode ? 26 : 25;
    let desiredBank = clamp(hdgErr * 1.35, -maxBank, maxBank);
    // Standard-rate style cap at low speed
    const maxBankSpeed = Math.atan((tl.tasKt * 0.5144 * rad(3.2)) / 9.80665) * 180 / Math.PI;
    desiredBank = clamp(desiredBank, -Math.max(12, maxBankSpeed), Math.max(12, maxBankSpeed));
    const pDegS = deg(s.omega[0]);
    const rollErr = desiredBank - tl.rollDeg;
    this.rollInt = clamp(this.rollInt + rollErr * dt * 0.02, -0.08, 0.08);
    out.roll = clamp(rollErr * 0.052 - pDegS * 0.018 + this.rollInt, -1, 1);

    // ── Vertical guidance ──
    if (this.gsCaptured && this.verticalMode === "GS" && !this.flareMode && tl.aglFt < this.tune.flareAglStart) {
      this.flareMode = true;
      this.verticalMode = "FLARE";
      this.flareTime = 0;
      this.flareEntryPitch = tl.pitchDeg;
      this.vsInt = 0;
      this._emit("flare", { altFt: tl.aglFt });
      this._emit("fma", { text: "FLARE" });
    }
    if (this.verticalMode === "FLARE") this.flareTime += dt;

    let targetVS;
    switch (this.verticalMode) {
      case "ALT": {
        const errFt = this.mcp.altFt - tl.altFt;
        // Limit capture rate near the selected altitude.
        targetVS = clamp(errFt * 2.4, -1800, 1800);
        if (Math.abs(errFt) < 12) targetVS = clamp(errFt * 4, -80, 80);
        break;
      }
      case "VS": {
        targetVS = this.mcp.vsFpm;
        const errFt = this.mcp.altFt - tl.altFt;
        if (targetVS > 0 && errFt < 250) targetVS = Math.min(targetVS, Math.max(-300, errFt * 3.2));
        if (targetVS < 0 && errFt > -250) targetVS = Math.max(targetVS, Math.min(300, errFt * 3.2));
        break;
      }
      case "VNAV": {
        const errFt = this.mcp.altFt - tl.altFt;
        targetVS = clamp(errFt * 2.2, -2200, 2200);
        break;
      }
      case "GS": {
        const gsErr = this._gsErrorFt(tl);
        const gsKt = Math.max(95, tl.gsKt);
        targetVS = -5.308 * gsKt - clamp(gsErr * 7.5, -450, 500);
        break;
      }
      case "FLARE": {
        targetVS = -clamp(tl.aglFt * this.tune.flareGain + this.tune.flareBias, this.tune.flareMinVS, this.tune.flareMaxVS);
        break;
      }
      default:
        targetVS = 0;
    }
    this.lastTargetVS = targetVS;

    const vsErr = targetVS - tl.vsFpm;
    // Cascade VS -> pitch attitude -> elevator. The VS error shifts the pitch target; a slow
    // integrator supplies the trim attitude, while pitch-rate feedback damps the short period.
    const flare = this.verticalMode === "FLARE";
    const T = this.tune;
    this.vsInt = clamp(this.vsInt + vsErr * dt, -7000, 7000);
    const kPitch = flare ? T.flarePitch : T.gsPitch;   // deg of attitude target per fpm of VS error
    const kInt = flare ? T.flareInt : T.gsInt;         // deg per (fpm·s)
    const pitchRateDeg = deg(s.omega[1]);
    if (flare) {
      // Flare attitude profile: smoothly raise the nose from the approach attitude while a
      // bounded VS term keeps the sink rate near the flare target.
      const ramp = 1 - Math.exp(-this.flareTime / T.flareTau);
      const vsAssist = clamp(vsErr * T.flareVsK, -T.flareVsClamp, T.flareVsClamp);
      const attTarget = clamp(this.flareEntryPitch + T.flareAdd * ramp + vsAssist, -5, 12);
      out.pitch = clamp((attTarget - tl.pitchDeg) * T.flareElevP - pitchRateDeg * T.flareElevD, -0.7, 0.85);
    } else {
      let pitchTarget = tl.pitchDeg + vsErr * kPitch + this.vsInt * kInt;
      pitchTarget = clamp(pitchTarget, -11, 14);
      const pitchErr = pitchTarget - tl.pitchDeg;
      out.pitch = clamp(pitchErr * T.gsElevP - pitchRateDeg * T.gsElevD, -0.7, 0.85);
    }

    // ── Rudder: yaw damper, turn coordination and runway alignment in late approach ──
    let yaw = clamp(deg(s.omega[0]) * 0.004 - s.omega[2] * 0.1, -0.25, 0.25);
    yaw += clamp((tl.rollDeg / 25) * 0.08, -0.12, 0.12);
    if (locMode && tl.aglFt < 180) {
      yaw += clamp(wrap180(r.headingDeg - tl.headingDeg) * 0.05, -0.35, 0.35);
    }
    out.yaw = clamp(yaw, -0.5, 0.5);

    return out;
  }

  /** FMA annunciator strings for the PFD. */
  getFMA() {
    const s = this.physics.getState();
    const speed = this.aThr ? (this.speedMode === "MACH" ? `MACH ${this.mcp.mach.toFixed(2)}` : "SPD") : "MAN";
    let lateral = "HDG";
    if (this.lateralMode === "LNAV") lateral = "LNAV";
    if (this.appArmed && !this.locCaptured) lateral = "LOC*";
    if (this.locCaptured) lateral = "LOC";
    let vertical = this.verticalMode;
    if (this.verticalMode === "GS") vertical = "G/S";
    if (this.verticalMode === "FLARE") vertical = "FLARE";
    if (this.appArmed && !this.gsCaptured && this.verticalMode !== "GS") vertical = "G/S*";
    if (this.verticalMode === "ALT") vertical = "ALT";
    const apStatus = this.apOn ? (this.autolandArmed && this.gsCaptured ? "LAND" : "AP1") : "AP OFF";
    return {
      speed: this.aThr ? speed : "MAN",
      lateral: this.apOn ? lateral : (this.appArmed ? "LOC*" : lateral),
      vertical: this.apOn ? vertical : "MAN",
      status: apStatus,
      apOn: this.apOn, aThr: this.aThr, appArmed: this.appArmed,
      locCaptured: this.locCaptured, gsCaptured: this.gsCaptured,
      flare: this.verticalMode === "FLARE", retard: this.retard, autoland: this.autolandArmed && this.gsCaptured,
    };
  }
}
