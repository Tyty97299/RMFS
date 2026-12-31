/**
 * RMFS 6-DOF rigid-body flight dynamics.
 *
 * Model summary
 *  - World frame: local NED tangent plane anchored at the active runway threshold elevation.
 *  - Body quaternion integrates angular rates with full rigid-body inertia coupling.
 *  - Forces: lift (with flaps, ground effect, stall break), induced/parasitic drag, gear/flap/spoiler drag,
 *    side force, gravity, density-lapsed engine thrust with spool lag, wheel brakes, rolling friction.
 *  - Ground mode: kinematic ground roll with nose-wheel steering, rotation, braking, autobrake, reverse thrust,
 *    runway excursion and touchdown detection.
 *  - All inputs are unitless pilot controls; outputs are SI physics values + telemetry helpers.
 */
import {
  clamp, deg, rad, wrap360, wrap180, smoothstep, approach,
  v3, q4, quatFromEuler, eulerFromQuat, atmosphere, lerp,
} from "./math.js";
import {
  M_TO_FT, FT_TO_M, KT_TO_MS, NM_TO_M, MS_TO_FPM, G0,
  destinationPoint, latLonToLocal, localToLatLon,
} from "./geo.js";

export { G0 as GRAVITY };

const AUTOBRAKE_DECEL = [0, 1.0, 1.8, 2.6, 3.4];
const TAXI_SPEED_MAX = 18; // m/s

/** Build the runway context (local frame) for the active departure/arrival runway end. */
export function buildRunwayContext(airport, runway, end) {
  const hdg = ((end === "le" ? runway.le.heading : runway.he.heading) ?? 0) % 360;
  const start = end === "le" ? runway.le : runway.he;
  const thresholdElevM = (start.elevFt ?? airport.elevFt ?? 0) * FT_TO_M;
  const anchor = { lat: airport.lat, lon: airport.lon, elevM: thresholdElevM };
  const tLocal = latLonToLocal(start.lat, start.lon, anchor);
  const h = rad(hdg);
  const dirN = Math.cos(h), dirE = Math.sin(h);
  const far = destinationPoint(start.lat, start.lon, hdg, runway.lengthFt * FT_TO_M);
  const ctx = {
    airportId: airport.id,
    icao: airport.icao || airport.id,
    iata: airport.iata || "",
    airportName: airport.name,
    city: airport.city || "",
    endIdent: start.ident || (end === "le" ? runway.le.ident : runway.he.ident) || "RWY",
    oppIdent: end === "le" ? runway.he.ident : runway.le.ident,
    headingDeg: hdg,
    dirN, dirE,
    lengthM: runway.lengthFt * FT_TO_M,
    widthM: Math.max(18, runway.widthFt * FT_TO_M),
    surface: runway.surface,
    lighted: runway.lighted,
    anchor,
    elevM: thresholdElevM,
    threshold: { lat: start.lat, lon: start.lon, n: tLocal.n, e: tLocal.e },
    far: { lat: far.lat, lon: far.lon, ...latLonToLocal(far.lat, far.lon, anchor) },
    runway,
    airport,
  };
  ctx.groundD = 0; // d measured downward from threshold elevation
  ctx.localFromLatLon = (lat, lon) => latLonToLocal(lat, lon, anchor);
  ctx.latLonFromLocal = (n, e) => localToLatLon(n, e, anchor);
  ctx.coords = (n, e) => {
    const dn = n - ctx.threshold.n, de = e - ctx.threshold.e;
    return {
      along: dn * dirN + de * dirE,
      cross: -dn * dirE + de * dirN,
      dme: -(dn * dirN + de * dirE),
      lateralM: -dn * dirE + de * dirN,
    };
  };
  ctx.contains = (n, e, marginM = 0) => {
    const c = ctx.coords(n, e);
    return c.along >= -marginM && c.along <= ctx.lengthM + marginM && Math.abs(c.cross) <= ctx.widthM / 2 + marginM;
  };
  ctx.pointAt = (alongM, crossM) => ({
    n: ctx.threshold.n + dirN * alongM + -dirE * crossM,
    e: ctx.threshold.e + dirE * alongM + dirN * crossM,
  });
  return ctx;
}

export function rateLanding(fpm, bankDeg = 0, centerlineM = 0) {
  const abs = Math.abs(fpm);
  let rating = "Butter";
  let stars = 5;
  if (abs > 600) { rating = "Very hard"; stars = 1; }
  else if (abs > 360) { rating = "Hard"; stars = 2; }
  else if (abs > 200) { rating = "Firm"; stars = 3; }
  else if (abs > 120) { rating = "Smooth"; stars = 4; }
  else { rating = "Butter"; stars = 5; }
  if (Math.abs(bankDeg) > 8) stars = Math.max(1, stars - 1);
  if (centerlineM > 20) stars = Math.max(1, stars - 1);
  const score = Math.round(clamp(100 - abs * 0.11 - Math.abs(bankDeg) * 1.2 - Math.max(0, centerlineM - 2) * 0.6, 5, 100));
  return { rating, stars, score };
}

function emptyControls() {
  return {
    pitch: 0, roll: 0, yaw: 0, throttle: 0, brake: 0,
    reverse: false,
    flapsIndex: 0, gearDown: true, spoilers: 0, spoilersArmed: false,
    parkingBrake: false, autobrake: 0,
  };
}

export class FlightPhysics {
  constructor({ aircraft, runway, weather = {}, fuelKg, payloadKg, assists = {} }) {
    this.aircraft = aircraft;
    this.runway = runway;
    this.weather = {
      windDirDeg: 250, windSpeedKt: 6, windGustKt: 0, tempC: 15, qnhHpa: 1013.25,
      turbulence: 0.05, cloudBaseFt: 4500, precip: 0, ...weather,
    };
    this.assists = {
      autoTrim: true, autoRudder: false, unlimitedFuel: false, landingAssist: false,
      ...assists,
    };
    this.config = {
      fuelKg: fuelKg ?? aircraft.defaultFuelKg,
      payloadKg: payloadKg ?? aircraft.defaultPayloadKg,
    };
    this.controls = emptyControls();
    this.events = [];
    this.time = 0;
    this._eventFlags = {};
    this._initState();
  }

  _initState() {
    const ac = this.aircraft;
    const fuelKg = clamp(this.config.fuelKg, 0, ac.fuelCapacityKg);
    const payloadKg = clamp(this.config.payloadKg, 0, ac.maxPayloadKg);
    this.state = {
      q: quatFromEuler(0, 0, 0),
      vel: [0, 0, 0],       // world NED m/s
      omega: [0, 0, 0],     // body rates rad/s [roll, pitch, yaw]
      pos: { n: 0, e: 0, d: 0 }, // NED metres from runway anchor (d = down)
      onGround: true,
      groundSpeed: 0,       // signed m/s along heading on ground
      groundPitch: 0,       // degrees during rotation
      fuelKg,
      payloadKg,
      massKg: ac.oewKg + payloadKg + fuelKg,
      gearPos: 1,
      engines: Array.from({ length: ac.engines.count }, () => ({ n1: 0.22, n2: 0.55, egt: 420, thrustN: 0, health: 1, running: true })),
      engineHealth: Array.from({ length: ac.engines.count }, () => 1),
      systems: { hydraulics: 1, instruments: 1, gearStuck: false, flapJam: false, hydraulicLeak: false },
      wind: { n: 0, e: 0, d: 0, speedKt: 0, dirDeg: 0 },
      tasMs: 0, iasKt: 0, mach: 0, aoaDeg: 0, aoaRad: 0, gLoad: 1, stallSeverity: 0,
      stallWarning: false, overspeedWarning: false, vfeWarning: false,
      crashed: false, crashReason: "", pushback: false, pushbackRemainingM: 0,
      touchedDown: false, lastTouchdown: null, flightTime: 0, maxAltFt: 0, maxG: 1,
      overspeedCount: 0, stallCount: 0, gpwsMinAglFt: 99999,
    };
  }

  /** Reconfigure payload/fuel at any phase. */
  setLoad({ fuelKg, payloadKg }) {
    const s = this.state, ac = this.aircraft;
    if (fuelKg != null) s.fuelKg = clamp(fuelKg, 0, ac.fuelCapacityKg);
    if (payloadKg != null) s.payloadKg = clamp(payloadKg, 0, ac.maxPayloadKg);
    s.massKg = ac.oewKg + s.payloadKg + s.fuelKg;
  }

  _emit(type, data = {}) {
    this.events.push({ type, t: this.time, ...data });
  }
  drainEvents() {
    const out = this.events;
    this.events = [];
    return out;
  }
  _once(key, type, data) {
    if (this._eventFlags[key]) return;
    this._eventFlags[key] = true;
    this._emit(type, data);
  }

  // ─────────────────────────── scenario placement ───────────────────────────
  resetOnRunway({ flapsIndex } = {}) {
    const s = this.state, r = this.runway, ac = this.aircraft;
    this.time = 0;
    s.q = quatFromEuler(r.headingDeg, 0, 0);
    s.vel = [0, 0, 0];
    s.omega = [0, 0, 0];
    s.pos = { n: r.threshold.n, e: r.threshold.e, d: 0 };
    s.onGround = true;
    s.groundSpeed = 0;
    s.groundPitch = 0;
    s.gearPos = 1;
    s.crashed = false;
    s.crashReason = "";
    s.touchedDown = false;
    s.lastTouchdown = null;
    s.stallWarning = false;
    s.overspeedWarning = false;
    const takeoffFlaps = flapsIndex ?? (ac.family === "A330" ? 2 : 3);
    this.controls = {
      ...emptyControls(),
      flapsIndex: takeoffFlaps,
      gearDown: true,
      throttle: 0,
    };
    this.config.fuelKg = s.fuelKg;
    this.config.payloadKg = s.payloadKg;
  }

  resetGate({ flapsIndex = 0 } = {}) {
    const r = this.runway, s = this.state;
    this.resetOnRunway({ flapsIndex });
    const mid = r.pointAt(r.lengthM * 0.52, r.widthM / 2 + 75);
    s.pos = { n: mid.n, e: mid.e, d: 0 };
    s.q = quatFromEuler(r.headingDeg, 0, 0);
    this.controls.parkingBrake = true;
    this.controls.throttle = 0;
    this.controls.gearDown = true;
    s.gearPos = 1;
  }

  /** Place on final approach at distanceNm before the threshold, aligned with the localizer. */
  resetFinal({ distanceNm = 5, speedKt, approachAngleDeg = 3, flapsIndex, gearDown = true } = {}) {
    const r = this.runway, s = this.state, ac = this.aircraft;
    this.time = 0;
    const flapsIdx = flapsIndex ?? ac.flapSettings.length - 1;
    const mass = ac.oewKg + s.payloadKg + s.fuelKg;
    const weightRatio = Math.sqrt(mass / ac.mtowKg);
    const fullFlap = ac.flapSettings[ac.flapSettings.length - 1];
    const critFull = rad(ac.wing.maxAoA - 3.2 * fullFlap.ratio);
    const clMaxFull = 0.08 + ac.wing.clAlpha * critFull + fullFlap.cl;
    const vsMs = Math.sqrt((2 * mass * G0) / (1.225 * ac.wing.wingAreaM2 * clMaxFull));
    // A real VAPP has a 1.3 Vs margin in the landing configuration; never go below it.
    const vapp = speedKt ?? Math.max(ac.vSpeeds.vapp * clamp(weightRatio, 0.82, 1.06) + 5, vsMs * 1.3 * 1.943844 + 2);
    const dme = distanceNm * NM_TO_M;
    const altM = dme * Math.tan(rad(approachAngleDeg)) + 15; // threshold crossing height
    const p = r.pointAt(-dme, 0);
    const hdg = r.headingDeg;
    // A trimmed 3° approach at VAPP sits at a low pitch attitude; starting here avoids a large transient.
    const pitchDeg = 0.2;
    s.q = quatFromEuler(hdg, pitchDeg, 0);
    s.pos = { n: p.n, e: p.e, d: -altM };
    s.onGround = false;
    s.groundSpeed = 0;
    s.groundPitch = 0;
    s.crashed = false;
    s.crashReason = "";
    s.touchedDown = false;
    s.lastTouchdown = null;
    s.gearPos = gearDown ? 1 : 0;
    // Ground speed includes the headwind component so that TAS equals vapp.
    const wind = this._windVector(0);
    const tas = vapp * KT_TO_MS;
    const fwd = [Math.cos(rad(hdg)), Math.sin(rad(hdg)), 0];
    s.vel = [fwd[0] * tas + wind.n, fwd[1] * tas + wind.e, -tas * Math.sin(rad(approachAngleDeg)) + wind.d];
    s.omega = [0, 0, 0];
    this.controls = {
      ...emptyControls(),
      flapsIndex: flapsIdx,
      gearDown,
      throttle: 0,
      spoilers: 0,
    };
    for (const e of s.engines) {
      e.n1 = 0.42; e.n2 = 0.72; e.egt = 520; e.running = true;
    }
    // Prime the air-data block so instruments and the autopilot have valid speeds immediately.
    this._aero(s, this.controls, mass);
  }

  // ─────────────────────────── control / failure API ───────────────────────────
  setFlaps(index) {
    const ac = this.aircraft;
    const s = this.state;
    const i = clamp(Math.round(index), 0, ac.flapSettings.length - 1);
    if (s.systems.flapJam) {
      this._once("flapJamWarn", "warning", { code: "FLAP_JAM", text: "FLAP JAM — flaps locked" });
      return false;
    }
    if (i === this.controls.flapsIndex) return true;
    this.controls.flapsIndex = i;
    this._emit("config", { item: "flaps", value: ac.flapSettings[i].label });
    return true;
  }

  setGear(down) {
    const s = this.state;
    if (s.systems.gearStuck) {
      this._once("gearStuckWarn", "warning", { code: "GEAR_STUCK", text: "GEAR STUCK — lever jammed" });
      return false;
    }
    down = Boolean(down);
    if (down === this.controls.gearDown) return true;
    this.controls.gearDown = down;
    this._emit("config", { item: "gear", value: down ? "DOWN" : "UP" });
    return true;
  }

  setSpoilers(value, armed = undefined) {
    this.controls.spoilers = clamp(value, 0, 1);
    if (armed !== undefined) this.controls.spoilersArmed = Boolean(armed);
    this._autoSpoilers = false;
  }

  armSpoilers(armed) {
    this.controls.spoilersArmed = Boolean(armed);
    if (!armed && this.controls.spoilers > 0.01 && !this._autoSpoilers) this.controls.spoilers = 0;
    if (armed && this.controls.spoilers === 0) this._emit("config", { item: "spoilers", value: "ARMED" });
    return this.controls.spoilersArmed;
  }

  setParkingBrake(on) {
    this.controls.parkingBrake = Boolean(on);
    if (on) this.controls.reverse = false;
    this._emit("config", { item: "parkingBrake", value: on ? "SET" : "OFF" });
  }

  setAutobrake(level) {
    this.controls.autobrake = clamp(Math.round(level), 0, 4);
    this._emit("config", { item: "autobrake", value: this.controls.autobrake || "OFF" });
  }

  startPushback() {
    const s = this.state;
    if (!s.onGround || s.crashed) return false;
    this.controls.parkingBrake = false;
    s.pushback = true;
    s.pushbackRemainingM = 55;
    this._emit("pushback", { active: true });
    return true;
  }

  fireFailure(type) {
    const s = this.state;
    const eng = s.engines;
    switch (type) {
      case "engine1":
      case "engine2": {
        const idx = type === "engine1" ? 0 : 1;
        s.engineHealth[idx] = 0;
        eng[idx].health = 0;
        eng[idx].running = false;
        eng[idx].n1 = 0.12;
        this._emit("failure", { kind: type, code: "ENG_FAIL", text: `ENG ${idx + 1} FLAMEOUT` });
        break;
      }
      case "gearStuck":
        s.systems.gearStuck = true;
        this._emit("failure", { kind: type, code: "GEAR_STUCK", text: "LANDING GEAR STUCK" });
        break;
      case "flapJam":
        s.systems.flapJam = true;
        this._emit("failure", { kind: type, code: "FLAP_JAM", text: "FLAP JAM" });
        break;
      case "hydraulics":
        s.systems.hydraulicLeak = true;
        s.systems.hydraulics = Math.min(s.systems.hydraulics, 0.72);
        this._emit("failure", { kind: type, code: "HYD_LEAK", text: "HYDRAULIC LEAK — controls degraded" });
        break;
      case "birdstrike": {
        const idx = s.engineHealth[0] >= s.engineHealth[1] ? 0 : 1;
        const h = Math.max(0.1, s.engineHealth[idx] - 0.8);
        s.engineHealth[idx] = h;
        eng[idx].health = h;
        this._emit("failure", { kind: type, code: "BIRD_STRIKE", text: `BIRD STRIKE — ENG ${idx + 1} DAMAGED` });
        this._emit("haptic", { style: "heavy" });
        break;
      }
      case "instruments":
        s.systems.instruments = s.systems.instruments > 0.5 ? 0 : 1;
        this._emit("failure", { kind: type, code: "INSTR_LOSS", text: s.systems.instruments < 0.5 ? "DISPLAYS LOST" : "DISPLAYS RESTORED" });
        break;
      default:
        break;
    }
  }

  clearFailures() {
    const s = this.state;
    s.systems = { hydraulics: 1, instruments: 1, gearStuck: false, flapJam: false, hydraulicLeak: false };
    s.engineHealth = s.engineHealth.map(() => 1);
    s.engines.forEach((e) => { e.health = 1; e.running = true; });
    this._eventFlags = {};
    this._emit("failuresCleared", {});
  }

  setWeather(weather) {
    this.weather = { ...this.weather, ...weather };
  }

  // ─────────────────────────── wind & atmosphere ───────────────────────────
  _windVector(t) {
    const w = this.weather;
    const dir = rad(w.windDirDeg || 0);
    const gustWave = 0.5 + 0.5 * Math.sin(t * 0.9 + 0.7);
    const speed = (w.windSpeedKt || 0) + (w.windGustKt || 0) * gustWave * 0.8;
    const turb = w.turbulence ?? 0.05;
    const n = -speed * KT_TO_MS * Math.cos(dir) + Math.sin(t * 1.7) * turb * 0.8;
    const e = -speed * KT_TO_MS * Math.sin(dir) + Math.sin(t * 1.3 + 1.1) * turb * 0.8;
    const d = Math.sin(t * 2.1 + 0.4) * turb * 0.35;
    return { n, e, d, speedKt: speed, dirDeg: w.windDirDeg || 0 };
  }

  // ─────────────────────────── aerodynamics ───────────────────────────
  _aero(s, ctl, mass) {
    const ac = this.aircraft;
    const wing = ac.wing;
    const flapsIdx = clamp(ctl.flapsIndex ?? 0, 0, ac.flapSettings.length - 1);
    const setting = ac.flapSettings[flapsIdx];
    const flapRatio = setting.ratio;
    const spoilers = clamp(ctl.spoilers || 0, 0, 1);
    const gearPos = s.onGround ? (ctl.gearDown ? 1 : s.gearPos) : s.gearPos;
    const altM = this.runway.elevM - s.pos.d;
    const atm = atmosphere(altM);
    const rho = atm.rho;
    const wind = this._windVector(this.time);
    s.wind = wind;
    const vRel = [s.vel[0] - wind.n, s.vel[1] - wind.e, s.vel[2] - wind.d];
    const vb = q4.rotateInv(s.q, vRel);
    const V = v3.len(vb);
    const qbar = 0.5 * rho * V * V;
    let aoa = 0, beta = 0;
    if (V > 1.2 && vb[0] > 0.5) {
      aoa = clamp(Math.atan2(vb[2], vb[0]), -0.6, 0.75);
      beta = clamp(Math.atan2(vb[1], Math.hypot(vb[0], vb[2])), -0.5, 0.5);
    }
    const aoaDeg = deg(aoa);
    const agl = Math.max(0, -s.pos.d);
    const ge = Math.exp(-Math.pow(agl / (0.28 * ac.wingspanM), 2));
    const spoilerLiftRed = (s.onGround ? 0.74 : 0.22) * spoilers;

    const flapCl = setting.cl;
    const clAlpha = wing.clAlpha;
    // Flaps lower the stall angle and add camber. Most of the flap lift arrives near the stall
    // (the camber "knee"), so the approach attitude stays realistic instead of flying nose-down.
    const critAoA = rad(wing.maxAoA - 3.2 * flapRatio);
    const camber = 0.40 + 0.60 * smoothstep(0.055, critAoA * 0.92, Math.max(aoa, 0));
    const clMax = 0.08 + clAlpha * critAoA + flapCl;
    let cl, stallSev = 0;
    if (aoa > critAoA) {
      stallSev = clamp((aoa - critAoA) / 0.16, 0, 1);
      cl = Math.max(0.32 * clMax, clMax - 0.66 * clAlpha * (aoa - critAoA));
    } else if (aoa < -0.2) {
      cl = clAlpha * aoa + flapCl * 0.22;
      stallSev = clamp((-aoa - 0.2) / 0.16, 0, 1);
      cl = Math.max(cl, -0.75 * clMax);
    } else {
      cl = 0.08 + clAlpha * aoa + flapCl * camber;
    }
    const liftMul = (1 + 0.13 * ge) * (1 - spoilerLiftRed);
    cl *= liftMul;

    const AR = wing.wingAreaM2 / Math.pow(Math.max(ac.wingspanM, 1), 2) * Math.max(ac.wingspanM, 1) * Math.max(ac.wingspanM, 1) / wing.wingAreaM2; // = b²/S
    const aspect = (ac.wingspanM * ac.wingspanM) / wing.wingAreaM2;
    const cdi = (cl * cl) / (Math.PI * aspect * wing.oswald) * (1 - 0.42 * ge);
    const gearDrag = ac.family === "A330" ? 0.014 : 0.012;
    const cd = wing.cd0 + cdi
      + clamp(setting.cd * (1 - 0.12 * ge), 0, 0.5)
      + gearDrag * gearPos * (s.onGround ? 0.7 : 1)
      + 0.032 * spoilers
      + 0.03 * Math.abs(beta)
      + 0.055 * Math.pow(stallSev, 1.4);

    const S = wing.wingAreaM2;
    const L = qbar * S * cl;
    const D = qbar * S * cd;
    const sideF = -qbar * S * (0.9 * beta);

    const vhat = V > 0.05 ? v3.scale(vb, 1 / V) : [1, 0, 0];
    let liftDir = [vhat[2], 0, -vhat[0]];
    if (v3.len(liftDir) < 0.01) liftDir = [0, 0, -1];
    liftDir = v3.norm(liftDir);
    const dragDir = v3.scale(vhat, -1);

    // Moments (body axes)
    const hyd = 0.35 + 0.65 * clamp(s.systems.hydraulics, 0, 1);
    const hand = ac.handling;
    const b = ac.wingspanM;
    const cbar = S / b;
    const Vd = Math.max(V, 30);
    const p = s.omega[0], q = s.omega[1], r = s.omega[2];
    const aoaM = clamp(aoa, -0.35, 0.35);
    const rollAuth = clamp(ctl.roll || 0, -1, 1) * 0.085 * hand.rollPower * hyd;
    const pitchAuth = clamp(ctl.pitch || 0, -1, 1) * 0.52 * hand.pitchPower * hyd;
    const yawAuth = clamp(ctl.yaw || 0, -1, 1) * 0.075 * hand.yawPower * hyd;
    const Cl = rollAuth - 0.075 * beta - 0.40 * p * (b / (2 * Vd)) + 0.012 * r;
    const Cm = 0.018 - 0.68 * aoaM + pitchAuth - 0.05 * flapRatio - 25 * q * (cbar / (2 * Vd));
    const Cn = 0.95 * beta + yawAuth - 0.16 * r * (b / (2 * Vd)) + 0.018 * p;
    const qSb = qbar * S * b;
    const qSc = qbar * S * cbar;

    const inertia = this._inertia(mass);
    const torqueAero = [qSb * Cl, qSc * Cm, qSb * Cn];
    const torqueDamp = [
      -p * inertia[0] * 0.35,
      -q * inertia[1] * 1.15,
      -r * inertia[2] * 0.42,
    ];
    const torque = v3.add(torqueAero, torqueDamp);

    // Air-data telemetry
    const iasKt = V * Math.sqrt(rho / 1.225) * 1.943844;
    const mach = V / atm.a;
    const loadFactor = L / (mass * G0);
    s.tasMs = V;
    s.iasKt = iasKt;
    s.mach = mach;
    s.aoaDeg = aoaDeg;
    s.aoaRad = aoa;
    s.gLoad = loadFactor;
    s.stallSeverity = stallSev;
    s.critAoADeg = deg(critAoA);
    s.cl = cl;
    s.cd = cd;
    s.pressureAltFt = (1 - Math.pow(atm.p / 101325, 1 / 5.25588)) * 44330.77 * M_TO_FT;
    s.flapLabel = setting.label;
    s.qbar = qbar;
    s.density = rho;

    return {
      rho, V, qbar, aoa, beta, aoaDeg, stallSev, cl, cd, L, D, sideF, clMax, critAoA,
      ge, liftDir, dragDir, vhat, torque, inertia, hyd, setting, flapRatio, spoilers, gearPos,
      wind, vb, S, aspect,
    };
  }

  _inertia(mass) {
    const ac = this.aircraft;
    const b = ac.wingspanM, l = ac.lengthM;
    const Ix = 0.05 * mass * Math.pow(b / 2, 2);
    const Iy = 0.027 * mass * l * l;
    const Iz = Ix + Iy;
    return [Ix, Iy, Iz];
  }

  _engineStep(s, ctl, dt) {
    const ac = this.aircraft;
    const atm = atmosphere(this.runway.elevM - s.pos.d);
    const sigma = Math.pow(atm.rho / 1.225, 0.78);
    let totalThrust = 0;
    const tsfc = ac.engines.bypass < 2 ? 2.2e-5 : 1.75e-5;
    const hasFuel = s.fuelKg > 0.01 || this.assists.unlimitedFuel;
    if (!this.assists.unlimitedFuel && s.fuelKg <= 0.01) this._once("fuelOut", "warning", { code: "FUEL_OUT", text: "FUEL EXHAUSTED — engines flamed out" });
    const reverseActive = Boolean(ctl.reverse) && s.onGround && !s.crashed;
    for (let i = 0; i < s.engines.length; i++) {
      const e = s.engines[i];
      const health = clamp(s.engineHealth[i] ?? 1, 0, 1);
      e.health = health;
      let targetN1 = 0.22 + 0.78 * clamp(ctl.throttle || 0, 0, 1.04);
      if (reverseActive) targetN1 = 0.22 + 0.78 * clamp(Math.max(ctl.throttle || 0, 0.25), 0, 1);
      if (!health || !hasFuel || s.crashed) targetN1 = health ? 0.12 : 0.0;
      const spool = targetN1 > e.n1 ? ac.handling.spoolTime * 0.46 : ac.handling.spoolTime * 0.34;
      e.n1 += (targetN1 - e.n1) * (1 - Math.exp(-dt / spool));
      e.n2 = 0.52 + 0.46 * e.n1;
      const targetEgt = 340 + 610 * e.n1 + (e.n1 > 0.92 ? 40 : 0);
      e.egt += (targetEgt - e.egt) * (1 - Math.exp(-dt / 2.5));
      const frac = clamp((e.n1 - 0.22) / 0.78, 0, 1.05);
      let thrust = ac.engines.thrustKN * 1000 * (health > 0 && hasFuel && !s.crashed ? health : 0)
        * (0.03 + 0.97 * Math.pow(frac, 1.22)) * sigma;
      if (health > 0 && hasFuel && !s.crashed) thrust += ac.engines.thrustKN * 1000 * 0.018 * sigma; // idle trickle
      if (reverseActive) thrust *= -0.55;
      e.thrustN = thrust;
      e.running = health > 0 && hasFuel;
      totalThrust += thrust;
      if (!this.assists.unlimitedFuel) {
        const burn = Math.abs(thrust) * tsfc * (health > 0 ? 1 : 0.1) * dt + (health > 0 ? 0.035 * dt : 0);
        s.fuelKg = Math.max(0, s.fuelKg - burn);
      }
    }
    return totalThrust;
  }

  /** Advance the simulation by dt seconds. Returns the physics state. */
  step(dtRaw, overrides = null) {
    const dt = clamp(dtRaw, 1 / 300, 0.08);
    const s = this.state, ac = this.aircraft, r = this.runway;
    const ctl = overrides ? { ...this.controls, ...overrides } : this.controls;
    if (s.crashed) return s;
    this.time += dt;

    // Hydraulic leak degradation
    if (s.systems.hydraulicLeak) {
      s.systems.hydraulics = Math.max(0.18, s.systems.hydraulics - 0.017 * dt);
    }

    // Gear animation
    const gearTarget = ctl.gearDown ? 1 : 0;
    s.gearPos = approach(s.gearPos, gearTarget, dt / 6.0);

    const mass = ac.oewKg + s.payloadKg + s.fuelKg;
    s.massKg = mass;

    // Engines
    const totalThrust = this._engineStep(s, ctl, dt);
    // Pushback tug (ground only)
    if (s.onGround && s.pushback) {
      const speed = 1.6;
      const step = Math.min(speed * dt, s.pushbackRemainingM);
      const hdg = eulerFromQuat(s.q).heading;
      const f = [Math.cos(rad(hdg)), Math.sin(rad(hdg))];
      s.pos.n -= f[0] * step;
      s.pos.e -= f[1] * step;
      s.pushbackRemainingM -= step;
      if (s.pushbackRemainingM <= 0.001) {
        s.pushback = false;
        this._emit("pushback", { active: false });
      }
    }

    if (s.onGround) this._stepGround(dt, ctl, totalThrust, mass);
    else this._stepAir(dt, ctl, totalThrust, mass);

    // Bookkeeping
    s.flightTime = this.time;
    const altFt = (r.elevM - s.pos.d) * M_TO_FT;
    if (!s.onGround) s.maxAltFt = Math.max(s.maxAltFt, altFt);
    s.maxG = Math.max(s.maxG, s.gLoad);
    s.lastControls = { ...ctl };
    return s;
  }

  _stepGround(dt, ctl, totalThrust, mass) {
    const s = this.state, ac = this.aircraft, r = this.runway;
    const aero = this._aero(s, ctl, mass);
    const eul = eulerFromQuat(s.q);
    let hdg = r.headingDeg + wrap180(eul.heading - r.headingDeg); // keep continuous around runway direction
    // If at gate (outside runway) keep world heading continuous
    const contHdg = Math.atan2(Math.sin(rad(eul.heading)), Math.cos(rad(eul.heading)));
    hdg = s.pos && Math.hypot(s.pos.n - r.threshold.n, s.pos.e - r.threshold.e) > r.lengthM + 1200 ? deg(contHdg) : r.headingDeg + wrap180(eul.heading - r.headingDeg);
    let pitchDeg = s.groundPitch;
    let gs = s.groundSpeed;

    // Engine + aerodynamic force projected along ground heading (horizontal)
    const hRad = rad(hdg);
    const fwd = [Math.cos(hRad), Math.sin(hRad), 0];
    // Total aero + thrust body force (gravity is handled by the ground normal)
    const F_body = [
      totalThrust + aero.D * aero.dragDir[0] + aero.L * aero.liftDir[0],
      aero.sideF,
      aero.D * aero.dragDir[2] + aero.L * aero.liftDir[2],
    ];
    const F_world = q4.rotate(s.q, F_body);
    let F_fwd = v3.dot(F_world, fwd);
    if (Math.abs(gs) < 0.05) F_fwd = Math.max(-mass * 0.02 * G0, Math.min(mass * 0.02 * G0, F_fwd));

    // Brakes
    let brakeDecel = 0;
    if (ctl.parkingBrake) brakeDecel = Math.max(brakeDecel, 5.5);
    if (ctl.brake > 0.02) brakeDecel = Math.max(brakeDecel, clamp(ctl.brake, 0, 1) * 4.6);
    const ab = clamp(Math.round(ctl.autobrake || 0), 0, 4);
    if (ab > 0 && (ctl.throttle || 0) < 0.12 && Math.abs(gs) > 1.2) brakeDecel = Math.max(brakeDecel, AUTOBRAKE_DECEL[ab] + 0.45 * aero.spoilers);
    // Off-runway grass drag
    const onRunway = r.contains(s.pos.n, s.pos.e);
    if (!onRunway) brakeDecel += 0.55 + 0.012 * Math.abs(gs);

    const rollRes = 0.015 * G0;
    let accel = F_fwd / mass;
    const resist = brakeDecel + rollRes;
    if (Math.abs(gs) > 0.12) {
      accel -= Math.sign(gs) * resist;
    } else if (Math.abs(accel) <= resist && !s.pushback) {
      accel = 0;
      gs = 0;
    }
    // Pushback tug handles motion itself; hold brakes otherwise
    if (s.pushback) {
      gs = 0;
      accel = 0;
    }
    gs = clamp(gs + accel * dt, -3.5, 125);
    if (Math.abs(gs) < 0.0005) gs = 0;
    if (ctl.reverse && gs < 0) gs = Math.min(0, gs);

    // Steering & taxi limits
    const steerSpeed = Math.abs(gs);
    const steerGain = clamp(7.5 / (steerSpeed + 5), 0.02, 0.62) * clamp(0.2 + steerSpeed / 6, 0.2, 1);
    const steerDir = gs < -0.2 ? -1 : 1;
    hdg = wrap360(hdg + (ctl.yaw || 0) * steerGain * steerDir * dt);
    if (steerSpeed > TAXI_SPEED_MAX && !onRunway) {
      // keep it simple: grass limits acceleration rather than hard-clamping speed
    }

    // Rotation (pitch about the main gear)
    const weightRatio = Math.sqrt(mass / ac.mtowKg);
    const vr = ac.vSpeeds.vr * clamp(weightRatio, 0.8, 1.08);
    const rotateSpeed = vr * 0.86;
    let targetPitch = 0;
    const pulling = clamp(ctl.pitch || 0, 0, 1);
    if (pulling > 0.1 && aero.V >= rotateSpeed * KT_TO_MS * 0.9) {
      targetPitch = pulling * (ac.family === "A330" ? 11.5 : 10.5);
    }
    if (pitchDeg < targetPitch) pitchDeg = Math.min(targetPitch, pitchDeg + 2.6 * dt * (0.5 + pulling));
    else pitchDeg = Math.max(targetPitch, pitchDeg - 3.2 * dt);
    s.groundPitch = pitchDeg;

    // Ground motion
    s.pos.n += Math.cos(rad(hdg)) * gs * dt;
    s.pos.e += Math.sin(rad(hdg)) * gs * dt;
    s.pos.d = 0;
    s.groundSpeed = gs;
    s.q = quatFromEuler(hdg, pitchDeg, 0);
    s.omega = [0, 0, 0];
    s.vel = [Math.cos(rad(hdg)) * gs, Math.sin(rad(hdg)) * gs, 0];

    // Runway excursion at speed
    if (!onRunway && Math.abs(gs) > 22) {
      this._once("runwayExcursion", "crash", { reason: "Runway excursion — left the paved surface at speed", soft: true });
      s.crashed = true;
      s.crashReason = "Runway excursion";
      this._emit("crash", { reason: s.crashReason });
      return;
    }

    // Recompute lift with the rotated attitude and check for liftoff
    const aero2 = this._aero(s, ctl, mass);
    const weight = mass * G0;
    const critTO = rad(ac.wing.maxAoA - 3.2 * aero2.flapRatio);
    const clMaxTO = 0.08 + ac.wing.clAlpha * critTO + aero2.setting.cl;
    const dynamicVs = Math.sqrt((2 * weight) / (1.225 * ac.wing.wingAreaM2 * clMaxTO));
    if (
      pitchDeg > 0.8 && pulling > 0.08 && gs > 5 &&
      aero2.V > dynamicVs * 1.03 &&
      aero2.L > weight * 1.003
    ) {
      s.onGround = false;
      s.groundSpeed = 0;
      s.vel = [Math.cos(rad(hdg)) * gs, Math.sin(rad(hdg)) * gs, -0.35];
      s.omega = [0, rad(0.6), 0];
      s.groundPitch = pitchDeg;
      if (ctl.spoilersArmed) { ctl.spoilers = 0; ctl.spoilersArmed = false; this._autoSpoilers = false; }
      this._emit("liftoff", { iasKt: aero2.iasKt, pitchDeg });
      this._emit("haptic", { style: "medium" });
    }

    // Warnings on ground (stall only if rotating too slow is handled by lift check)
    s.stallWarning = false;
    s.overspeedWarning = aero2.iasKt > ac.vSpeeds.vmo + 4;
    s.vfeWarning = aero2.iasKt > aero2.setting.vfe + 4 && aero2.setting.ratio > 0.05;
    s.gLoad = 1;
  }

  _stepAir(dt, ctl, totalThrust, mass) {
    const s = this.state, ac = this.aircraft, r = this.runway;
    const aero = this._aero(s, ctl, mass);
    const S = aero.S;

    // Body forces
    const lift = aero.L, drag = aero.D;
    const F_body = [
      totalThrust + drag * aero.dragDir[0] + lift * aero.liftDir[0],
      aero.sideF + drag * aero.dragDir[1] + lift * aero.liftDir[1],
      drag * aero.dragDir[2] + lift * aero.liftDir[2],
    ];
    const F_world = q4.rotate(s.q, F_body);
    F_world[2] += mass * G0; // gravity (down positive)

    const acc = v3.scale(F_world, 1 / mass);
    s.vel = v3.add(s.vel, v3.scale(acc, dt));

    // Rigid body rotational dynamics: I ω' + ω × (I ω) = τ
    const I = aero.inertia;
    const Iw = [I[0] * s.omega[0], I[1] * s.omega[1], I[2] * s.omega[2]];
    const gyro = v3.cross(s.omega, Iw);
    const omegaDot = [
      (aero.torque[0] - gyro[0]) / I[0],
      (aero.torque[1] - gyro[1]) / I[1],
      (aero.torque[2] - gyro[2]) / I[2],
    ];
    s.omega = v3.add(s.omega, v3.scale(omegaDot, dt));
    // Keep angular rates finite in extreme upset
    s.omega = [clamp(s.omega[0], -3, 3), clamp(s.omega[1], -2, 2), clamp(s.omega[2], -2, 2)];
    const omegaQuat = [0, s.omega[0], s.omega[1], s.omega[2]];
    const qDot = q4.scale(q4.mul(s.q, omegaQuat), 0.5);
    s.q = q4.norm([s.q[0] + qDot[0] * dt, s.q[1] + qDot[1] * dt, s.q[2] + qDot[2] * dt, s.q[3] + qDot[3] * dt]);

    s.pos.n += s.vel[0] * dt;
    s.pos.e += s.vel[1] * dt;
    s.pos.d += s.vel[2] * dt;

    // Envelope warnings
    const crit = aero.critAoA;
    s.stallWarning = !s.onGround && (aero.stallSev > 0.02 || (aero.aoa > crit - 0.028)) && aero.V > 5;
    if (s.stallWarning) {
      if (!this._eventFlags.stallActive) {
        this._eventFlags.stallActive = true;
        s.stallCount += 1;
        this._emit("stall", { aoaDeg: aero.aoaDeg });
      }
    } else if (s.aoaRad < crit - 0.06) {
      this._eventFlags.stallActive = false;
    }
    const machMax = ac.vSpeeds.mmo;
    s.overspeedWarning = aero.iasKt > ac.vSpeeds.vmo + 3 || s.mach > machMax + 0.012;
    if (s.overspeedWarning) {
      if (!this._eventFlags.overspeedActive) {
        this._eventFlags.overspeedActive = true;
        s.overspeedCount += 1;
        this._emit("overspeed", { iasKt: aero.iasKt, mach: s.mach });
      }
    } else if (aero.iasKt < ac.vSpeeds.vmo - 5 && s.mach < machMax - 0.01) {
      this._eventFlags.overspeedActive = false;
    }
    s.vfeWarning = aero.setting.ratio > 0.05 && aero.iasKt > aero.setting.vfe + 5;
    if (s.vfeWarning) this._once("vfeOver", "warning", { code: "VFE", text: "FLAP OVERSPEED" });

    // Ground contact
    if (s.pos.d >= 0) {
      this._touchdown(aero, ctl, mass);
    }
  }

  _touchdown(aero, ctl, mass) {
    const s = this.state, r = this.runway, ac = this.aircraft;
    const eul = eulerFromQuat(s.q);
    const fpm = -s.vel[2] * MS_TO_FPM;
    const coords = r.coords(s.pos.n, s.pos.e);
    const onRunway = coords.along >= -5 && coords.along <= r.lengthM + 30 && Math.abs(coords.cross) <= r.widthM / 2 + 2;
    const gearOk = ctl.gearDown && s.gearPos > 0.92;
    const wingStrike = Math.abs(eul.roll) > 18;
    const extremeSink = fpm < -2100;
    const noseStrike = Math.abs(eul.pitch) > 18;
    s.pos.d = 0;
    s.groundPitch = clamp(eul.pitch, 0, 10);
    s.lastTouchdown = { fpm, onRunway, centerlineM: Math.abs(coords.cross), alongM: coords.along, bankDeg: eul.roll, pitchDeg: eul.pitch, time: this.time };

    if (!onRunway || !gearOk || wingStrike || extremeSink || noseStrike) {
      let reason = "Hard landing";
      if (!gearOk) reason = "Gear-up landing";
      else if (!onRunway) reason = "Landed off the runway";
      else if (wingStrike) reason = "Wing strike on touchdown";
      else if (extremeSink) reason = "Excessive sink rate";
      else if (noseStrike) reason = "Nose strike";
      s.onGround = true;
      s.crashed = true;
      s.crashReason = reason;
      s.groundSpeed = 0;
      s.vel = [0, 0, 0];
      s.omega = [0, 0, 0];
      s.crashed = true;
      this._emit("crash", { reason, fpm, centerlineM: Math.abs(coords.cross) });
      return;
    }

    const fwd = [r.dirN, r.dirE];
    const gs = Math.max(0, s.vel[0] * fwd[0] + s.vel[1] * fwd[1]);
    s.onGround = true;
    s.groundSpeed = gs;
    s.groundPitch = clamp(eul.pitch, 0, 10);
    s.vel = [r.dirN * gs, r.dirE * gs, 0];
    s.omega = [0, 0, 0];
    s.touchedDown = true;
    s.q = quatFromEuler(eul.heading, s.groundPitch, 0);
    const rating = rateLanding(fpm, eul.roll, Math.abs(coords.cross));
    s.lastTouchdown = { ...s.lastTouchdown, ...rating, groundSpeedKt: gs * 1.94384 };
    if (ctl.spoilersArmed || (ctl.autobrake || 0) > 0) {
      ctl.spoilers = 1;
      this.controls.spoilers = 1;
      ctl.spoilersArmed = false;
      this.controls.spoilersArmed = false;
      this._autoSpoilers = true;
    }
    this._emit("touchdown", s.lastTouchdown);
    this._emit("haptic", { style: Math.abs(fpm) > 260 ? "heavy" : "medium" });
    if (fpm < -350) this._emit("warning", { code: "HARD_LANDING", text: "HARD LANDING" });
  }

  // ─────────────────────────── telemetry ───────────────────────────
  getTelemetry() {
    const s = this.state, r = this.runway, ac = this.aircraft;
    const eul = eulerFromQuat(s.q);
    const latLon = r.latLonFromLocal(s.pos.n, s.pos.e);
    const altFt = (r.elevM - s.pos.d) * M_TO_FT;
    const aglFt = Math.max(0, -s.pos.d * M_TO_FT);
    const gsMs = s.onGround ? Math.abs(s.groundSpeed) : Math.hypot(s.vel[0], s.vel[1]);
    const wind = s.wind || { speedKt: 0, dirDeg: 0 };
    return {
      lat: latLon.lat, lon: latLon.lon,
      headingDeg: wrap360(eul.heading), pitchDeg: eul.pitch, rollDeg: eul.roll,
      altFt, aglFt, altM: r.elevM - s.pos.d,
      iasKt: s.iasKt, tasKt: s.tasMs * 1.943844, gsKt: gsMs * 1.943844, mach: s.mach,
      vsFpm: s.onGround ? 0 : -s.vel[2] * MS_TO_FPM,
      aoaDeg: s.aoaDeg, gLoad: s.gLoad,
      onGround: s.onGround, touchedDown: s.touchedDown, gearPos: s.gearPos, flapLabel: s.flapLabel,
      massKg: s.massKg, fuelKg: s.fuelKg, fuelPct: (s.fuelKg / ac.fuelCapacityKg) * 100,
      payloadKg: s.payloadKg, n1: s.engines.map((e) => e.n1), egt: s.engines.map((e) => e.egt),
      thrustN: s.engines.reduce((a, e) => a + e.thrustN, 0),
      stallWarning: s.stallWarning, overspeedWarning: s.overspeedWarning, vfeWarning: s.vfeWarning,
      stallSeverity: s.stallSeverity, crashed: s.crashed, crashReason: s.crashReason,
      windSpeedKt: wind.speedKt, windDirDeg: wind.dirDeg,
      coords: r.coords(s.pos.n, s.pos.e),
      pressureAltFt: s.pressureAltFt, fuelFlowKgH: 0,
    };
  }

  getState() { return this.state; }
  getControls() { return this.controls; }
}
