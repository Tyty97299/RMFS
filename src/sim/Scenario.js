import { buildRunwayContext, FlightPhysics } from "./FlightPhysics.js";
import { Autopilot } from "./Autopilot.js";
import { pickPreferredRunway } from "../data/index.js";

/**
 * Create a complete simulation state for a flight phase.
 * mode: "runway" | "gate" | "final3" | "final10"
 */
export function createScenario({
  aircraft, airport, runwaySpec = null, mode = "runway", weather = null, load = null, assists = {}, route = [],
}) {
  const wind = weather || { windDirDeg: 0, windSpeedKt: 0, windGustKt: 0, tempC: 15, qnhHpa: 1013.25, turbulence: 0.04, cloudBaseFt: 6000, cloudCoverPct: 20, precip: 0 };
  const preferred = pickPreferredRunway(airport, wind.windDirDeg || 0, wind.windSpeedKt || 0);
  const spec = runwaySpec || preferred;
  const rwy = airport.runways.find((r) => String(r.id) === String(spec.runwayId)) || airport.runways[0];
  const end = spec.end || (rwy.le.ident === spec.ident ? "le" : spec.ident === rwy.he.ident ? "he" : preferred?.end) || "le";
  const runway = buildRunwayContext(airport, rwy, end);
  const isFinal = mode === "final3" || mode === "final10";
  const fuelFrac = mode === "gate" ? 0.32 : isFinal ? 0.22 : 0.42;
  const payloadFrac = mode === "gate" ? 0.62 : isFinal ? 0.62 : 0.70;
  const fuelKg = load?.fuelKg ?? Math.round(aircraft.fuelCapacityKg * fuelFrac);
  const payloadKg = load?.payloadKg ?? Math.round(aircraft.maxPayloadKg * payloadFrac);
  const physics = new FlightPhysics({ aircraft, runway, weather: wind, fuelKg, payloadKg, assists });

  if (mode === "gate") {
    physics.resetGate();
  } else if (isFinal) {
    physics.resetFinal({ distanceNm: mode === "final10" ? 10 : 3 });
    physics.setAutobrake(3);
    physics.armSpoilers(true);
  } else {
    physics.resetOnRunway();
  }

  const autopilot = new Autopilot(physics);
  autopilot.setRoute(route || []);
  if (isFinal) {
    autopilot.configureForApproach(physics.getTelemetry().iasKt);
  } else {
    autopilot.configureForTakeoff();
  }
  // Final approach starts in autoland; runway & gate start with the pilot in command.
  if (!isFinal) {
    autopilot.apOn = false;
    autopilot.aThr = false;
  }

  return {
    aircraft, airport, runway, runwaySpec: {
      runwayId: rwy.id, end, ident: runway.endIdent, heading: runway.headingDeg,
      lengthFt: rwy.lengthFt, widthFt: rwy.widthFt, lat: runway.threshold.lat, lon: runway.threshold.lon,
    },
    physics, autopilot, mode, weather: wind, startedAt: Date.now(), route: route || [],
  };
}

/** Runway ends formatted for the planner. */
export function runwaySummary(rwy) {
  return `${rwy.ident} · ${Math.round(rwy.lengthFt).toLocaleString("en-US")} ft · ${rwy.surface}`;
}
