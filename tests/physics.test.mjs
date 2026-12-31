import test from "node:test";
import assert from "node:assert/strict";
import { createScenario } from "../src/sim/Scenario.js";
import { rateLanding } from "../src/sim/FlightPhysics.js";
import { aircraftList, getAirport } from "../src/data/index.js";

const CALM = { windDirDeg: 0, windSpeedKt: 0, windGustKt: 0, tempC: 15, qnhHpa: 1013.25, turbulence: 0.02, cloudBaseFt: 8000, cloudCoverPct: 0, precip: 0 };
const WINDY = { windDirDeg: 250, windSpeedKt: 12, windGustKt: 20, tempC: 10, qnhHpa: 1005, turbulence: 0.25, cloudBaseFt: 3000, cloudCoverPct: 80, precip: 0.2 };
const DT = 1 / 60;

/** Same control mixing the app uses: the AP only drives the axes it has engaged. */
function apStep(sim, dt = DT) {
  const { autopilot: ap, physics: ph } = sim;
  const cmd = ap.update(dt);
  const ov = { pitch: 0, roll: 0, yaw: 0 };
  if (cmd) {
    if (ap.apOn) {
      if (cmd.roll !== undefined) ov.roll = cmd.roll;
      if (cmd.pitch !== undefined) ov.pitch = cmd.pitch;
      if (cmd.yaw !== undefined) ov.yaw = cmd.yaw;
    }
    if (cmd.throttle !== undefined && ap.aThr) ov.throttle = cmd.throttle;
  }
  return ph.step(dt, ov);
}

test("rateLanding maps touchdown rates to the expected ratings", () => {
  assert.equal(rateLanding(-80, 0, 0).rating, "Butter");
  assert.equal(rateLanding(-80, 0, 0).stars, 5);
  assert.equal(rateLanding(-160, 0, 0).rating, "Smooth");
  assert.equal(rateLanding(-300, 0, 0).rating, "Firm");
  assert.equal(rateLanding(-500, 0, 0).rating, "Hard");
  assert.equal(rateLanding(-700, 0, 0).rating, "Very hard");
  // A steep bank or a big centreline miss costs a star.
  assert.equal(rateLanding(-80, 12, 0).stars, 4);
  assert.equal(rateLanding(-80, 0, 35).stars, 4);
});

test("runway scenario: every aircraft rotates, lifts off and climbs", () => {
  const airport = getAirport("LFPG");
  for (const aircraft of aircraftList) {
    const sim = createScenario({ aircraft, airport, mode: "runway", weather: CALM });
    const { physics: ph } = sim;
    let t = 0, liftoffT = null, crashed = false;
    while (t < 80) {
      const pre = ph.getTelemetry();
      // Pilot technique: full thrust, rotate at Vr, ease the pitch after liftoff.
      const pitch = !pre.onGround ? 0.1 : pre.iasKt >= aircraft.vSpeeds.vr - 3 ? 0.55 : 0;
      ph.step(DT, { throttle: 1, brake: 0, reverse: false, parkingBrake: false, pitch });
      t += DT;
      const tl = ph.getTelemetry();
      if (!liftoffT && !tl.onGround) liftoffT = t;
      if (tl.crashed) { crashed = true; break; }
    }
    const tl = ph.getTelemetry();
    assert.equal(crashed, false, `${aircraft.id} crashed on takeoff: ${tl.crashReason}`);
    assert.ok(liftoffT !== null && liftoffT > 12 && liftoffT < 52, `${aircraft.id} liftoff time ${liftoffT}`);
    assert.ok(tl.altFt > airport.elevFt + 120, `${aircraft.id} did not climb enough: ${tl.altFt} ft`);
    assert.ok(tl.vsFpm > 0, `${aircraft.id} vertical speed not positive after takeoff: ${tl.vsFpm}`);
    assert.ok(tl.iasKt > aircraft.vSpeeds?.vr * 0.8, `${aircraft.id} airspeed too low: ${tl.iasKt}`);
  }
});

test("final approach: autoland touches down softly and rolls out without a crash", () => {
  const cases = [];
  for (const airportCode of ["LFPG", "KJFK", "EGLL"]) {
    for (const acId of ["a330-300", "b737-800", "a330-900neo"]) {
      cases.push({ airportCode, acId, weather: CALM });
      cases.push({ airportCode, acId, weather: WINDY });
    }
  }
  for (const c of cases) {
    const aircraft = aircraftList.find((a) => a.id === c.acId);
    const airport = getAirport(c.airportCode);
    const sim = createScenario({ aircraft, airport, mode: "final3", weather: c.weather });
    const { physics: ph } = sim;
    let t = 0, touchdown = null;
    while (t < 240 && !touchdown) {
      apStep(sim);
      t += DT;
      const tl = ph.getTelemetry();
      assert.equal(tl.crashed, false, `${c.acId} @ ${c.airportCode} crashed before touchdown: ${tl.crashReason}`);
      if (tl.touchedDown) touchdown = { ...ph.state.lastTouchdown };
    }
    assert.ok(touchdown, `${c.acId} @ ${c.airportCode} did not touch down within 240 s`);
    const label = `${c.acId} @ ${c.airportCode} (${c.weather === CALM ? "calm" : "wind"})`;
    assert.ok(touchdown.fpm < -20 && touchdown.fpm > -650, `${label}: touchdown ${Math.round(touchdown.fpm)} fpm`);
    assert.ok(Math.abs(touchdown.centerlineM) < 25, `${label}: centreline error ${touchdown.centerlineM.toFixed(1)} m`);
    for (let i = 0; i < 25 / DT; i++) {
      apStep(sim);
      assert.equal(ph.getTelemetry().crashed, false, `${label}: crashed during rollout (${ph.getTelemetry().crashReason})`);
    }
  }
});

test("gate pushback scenario starts on stand and pushes back", () => {
  const aircraft = aircraftList.find((a) => a.id === "a330-300");
  const airport = getAirport("LFPG");
  const sim = createScenario({ aircraft, airport, mode: "gate", weather: CALM });
  const tl0 = sim.physics.getTelemetry();
  assert.equal(tl0.onGround, true);
  assert.equal(tl0.gsKt, 0);
  const p0 = { ...sim.physics.state.pos };
  assert.equal(sim.physics.startPushback(), true);
  for (let i = 0; i < 10 / DT; i++) sim.physics.step(DT, { brake: 0, parkingBrake: false });
  const tl1 = sim.physics.getTelemetry();
  const moved = Math.hypot(sim.physics.state.pos.n - p0.n, sim.physics.state.pos.e - p0.e);
  assert.equal(tl1.crashed, false);
  assert.ok(moved > 10 && moved < 20, `pushback moved ${moved.toFixed(1)} m in 10 s (expected ~16 m)`);
  // Finish the 55 m push and make sure the tug releases the aircraft.
  for (let i = 0; i < 40 / DT; i++) sim.physics.step(DT, { brake: 1 });
  assert.equal(sim.physics.state.pushback, false);
  assert.ok(sim.physics.getTelemetry().gsKt < 1, "aircraft kept rolling after pushback with brakes set");
});
