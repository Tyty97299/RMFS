import test from "node:test";
import assert from "node:assert/strict";
import {
  parseMetarJson, syntheticWeather, timeForPreset, lightingPhase, windComponents, formatWind, solarPosition,
} from "../src/sim/Weather.js";

test("parseMetarJson reads wind, visibility, clouds, temperature and QNH", () => {
  const wx = parseMetarJson({
    icaoId: "LFPG",
    rawOb: "LFPG 311200Z 27012G20KT 9999 SCT030 BKN060 18/10 Q1015",
    wdir: 270, wspd: 12, wgst: 20, visib: "6+", temp: 18, dewp: 10, altim: 1015.2,
    clouds: [{ cover: "SCT", base: 3000 }, { cover: "BKN", base: 6000 }],
    reportTime: "2026-12-31T12:00:00Z",
  }, "TAF LFPG 311100Z 3112/0118 27012KT 9999 SCT030");
  assert.equal(wx.source, "LIVE METAR");
  assert.equal(wx.windDirDeg, 270);
  assert.equal(wx.windSpeedKt, 12);
  assert.equal(wx.windGustKt, 20);
  assert.equal(wx.visibilityKm, 10);
  assert.equal(wx.ceilingFt, 6000);
  assert.equal(wx.cloudBaseFt, 3000);
  assert.equal(wx.tempC, 18);
  assert.equal(wx.dewC, 10);
  assert.ok(Math.abs(wx.qnhHpa - 1015.2) < 0.01);
  assert.equal(wx.flightCategory, "VFR");
  assert.equal(wx.weatherLabel, "Dry");
  assert.match(wx.rawTaf, /^TAF LFPG/);
});

test("parseMetarJson handles low visibility, fog and variable wind", () => {
  const wx = parseMetarJson({
    icaoId: "EGLL",
    rawOb: "EGLL 310650Z VRB03KT 0400 FG VV003 09/09 Q1008",
    wdir: "VRB", wspd: 3, visib: null, temp: 9, dewp: 9, altim: 1008,
    clouds: [{ cover: "VV", base: 300 }],
  });
  assert.equal(wx.windVariable, true);
  assert.equal(wx.windDirDeg, 0);
  assert.ok(wx.visibilityKm <= 0.5, `visibility ${wx.visibilityKm}`);
  assert.equal(wx.precipType, "fog");
  assert.equal(wx.weatherLabel, "Fog");
  assert.equal(wx.ceilingFt, 300);
  assert.ok(["LIFR", "IFR"].includes(wx.flightCategory));
});

test("parseMetarJson falls back to the raw string when JSON fields are missing", () => {
  const wx = parseMetarJson({
    icaoId: "KJFK",
    rawOb: "KJFK 311251Z 24015KT 1600 -RA BR OVC008 M02/M04 A2992",
    clouds: [],
  });
  assert.equal(wx.windDirDeg, 240);
  assert.equal(wx.windSpeedKt, 15);
  assert.equal(wx.tempC, -2);
  assert.equal(wx.dewC, -4);
  assert.equal(wx.qnhHpa, 1013); // no Q group in raw; falls back to standard pressure
  assert.equal(wx.weatherLabel, "Light rain");
  assert.ok(wx.turbulence > 0.3);
});

test("syntheticWeather is deterministic per day and physically plausible", () => {
  const airport = { icao: "LFPG", name: "Charles de Gaulle" };
  const a = syntheticWeather(airport);
  const b = syntheticWeather(airport);
  assert.equal(a.source, "SIMULATED");
  assert.equal(a.rawMetar, b.rawMetar);
  assert.ok(a.windSpeedKt >= 0 && a.windSpeedKt <= 20);
  assert.ok(a.windGustKt >= a.windSpeedKt);
  assert.ok(a.qnhHpa >= 990 && a.qnhHpa <= 1030);
  assert.ok(a.visibilityKm > 0);
  assert.ok(a.turbulence >= 0.05 && a.turbulence <= 0.6);
  assert.match(a.rawMetar, /^RMFS SIM LFPG /);
});

test("wind helpers compute head and crosswind", () => {
  const rwyHdg = 270;
  const head = windComponents(270, 20, rwyHdg);
  assert.ok(Math.abs(head.headwind - 20) < 1e-6);
  assert.ok(Math.abs(head.crosswind) < 1e-6);
  const side = windComponents(360, 10, 0); // wind from north, runway north
  assert.ok(Math.abs(side.headwind - 10) < 1e-6);
  const cross = windComponents(90, 10, 0); // wind from east, runway north
  assert.ok(Math.abs(cross.headwind) < 1e-6);
  assert.ok(Math.abs(cross.crosswind - 10) < 1e-6);
  assert.equal(formatWind({ windDirDeg: 274, windSpeedKt: 12, windGustKt: 12 }), "270° 12kt");
  assert.equal(formatWind({ windDirDeg: 0, windSpeedKt: 8, windGustKt: 17 }), "000° 8kt G17");
  assert.equal(formatWind({ windVariable: true, windSpeedKt: 4, windGustKt: 4 }), "VRB° 4kt");
});

test("solar position at LOWI matches the NOAA solar calculator within 1 degree (rule L2)", () => {
  // LOWI (47.260 N, 11.344 E), 2026-06-21 18:10 CEST = 16:10 UTC.
  // NOAA Solar Calculator reference: azimuth 275.0 deg, apparent elevation 28.1 deg.
  const sun = solarPosition(new Date("2026-06-21T16:10:00Z"), 47.260, 11.344);
  assert.ok(Math.abs(sun.azimuthDeg - 275.0) <= 1.0, `azimuth ${sun.azimuthDeg.toFixed(2)} deg vs NOAA 275.0 deg`);
  assert.ok(Math.abs(sun.apparentElevationDeg - 28.1) <= 1.0, `elevation ${sun.apparentElevationDeg.toFixed(2)} deg vs NOAA 28.1 deg`);
  // Sanity checks: solar noon in June is high, midnight is below the horizon.
  const noon = solarPosition(new Date("2026-06-21T11:15:00Z"), 47.260, 11.344);
  assert.ok(noon.apparentElevationDeg > 64 && noon.apparentElevationDeg < 68, `noon elevation ${noon.apparentElevationDeg.toFixed(2)}`);
  assert.ok(Math.abs(noon.azimuthDeg - 180) < 4, `noon azimuth ${noon.azimuthDeg.toFixed(2)}`);
  const midnight = solarPosition(new Date("2026-06-21T23:15:00Z"), 47.260, 11.344);
  assert.ok(midnight.apparentElevationDeg < -15, `midnight elevation ${midnight.apparentElevationDeg.toFixed(2)}`);
});

test("lighting presets map to the right local solar phase", () => {
  const base = new Date("2026-06-21T00:00:00Z");
  for (const preset of ["dawn", "day", "dusk", "night"]) {
    const lon = 2.55;
    const t = timeForPreset(preset, lon, base);
    assert.equal(lightingPhase(t, lon), preset, `${preset} -> ${t.toISOString()}`);
  }
  assert.ok(Math.abs(timeForPreset("live").getTime() - Date.now()) < 2000);
});
