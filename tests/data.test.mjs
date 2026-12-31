import test from "node:test";
import assert from "node:assert/strict";
import {
  aircraftList, liveries, airports, getAircraft, getLivery, getAirport, liveriesFor,
  listRunwayEnds, pickPreferredRunway, resolveRunway, searchAirports, ilsInfo,
  FEATURED_ROUTES, distanceBetween, bearingBetween,
} from "../src/data/index.js";

test("fleet: 20 distinct aircraft across A330 and B737 with complete specs", () => {
  assert.equal(aircraftList.length, 20);
  assert.equal(new Set(aircraftList.map((a) => a.id)).size, 20);
  const families = new Set(aircraftList.map((a) => a.family));
  assert.deepEqual([...families].sort(), ["A330", "B737"]);
  for (const ac of aircraftList) {
    assert.ok(ac.name && ac.engines?.model && ac.engines?.count >= 2, `${ac.id} engines`);
    assert.ok(ac.oewKg > 20000 && ac.mtowKg > ac.oewKg, `${ac.id} weights`);
    assert.ok(ac.vSpeeds?.vr > 100 && ac.cruiseKt > 300 && ac.ceilingFt > 30000, `${ac.id} speeds`);
    assert.ok(Array.isArray(ac.flapSettings) && ac.flapSettings.length >= 3, `${ac.id} flaps`);
    assert.ok(ac.lengthM > 25 && ac.wingspanM > 25, `${ac.id} airframe size`);
    assert.ok(ac.visual && ac.visual.enginePlacement, `${ac.id} visual config`);
    assert.ok(ac.registration, `${ac.id} registration`);
  }
  const fingerprints = new Set(aircraftList.map((a) => `${a.lengthM}-${a.wingspanM}-${a.engines.count}-${a.mtowKg}`));
  assert.ok(fingerprints.size >= 14, `only ${fingerprints.size} distinct airframes`);
});

test("liveries: broad catalogue and sensible per-aircraft filtering", () => {
  assert.ok(liveries.length >= 90, `only ${liveries.length} liveries`);
  assert.equal(new Set(liveries.map((l) => l.id)).size, liveries.length);
  for (const l of liveries) {
    assert.ok(l.name && Array.isArray(l.families) && l.families.length, `livery ${l.id} metadata`);
    assert.ok(l.colors?.base && l.colors?.tail, `livery ${l.id} colours`);
  }
  const a333 = getAircraft("a330-300");
  const b738 = getAircraft("b737-800");
  const beluga = getAircraft("a330-belugaxl");
  const mrtt = getAircraft("a330-mrtt");
  const list333 = liveriesFor(a333);
  const list738 = liveriesFor(b738);
  assert.ok(list333.length >= 10, `A330-300 has ${list333.length} liveries`);
  assert.ok(list738.length >= 8, `B737-800 has ${list738.length} liveries`);
  for (const l of list333) {
    assert.ok(l.families.includes("A330"), `${l.id} is not an A330 livery`);
    assert.equal(l.cargo, false, `${l.id} is a cargo livery on a passenger jet`);
  }
  for (const l of list738) assert.ok(l.families.includes("B737"), `${l.id} is not a B737 livery`);
  const bel = liveriesFor(beluga).map((l) => l.id);
  assert.ok(bel.includes("beluga_whale"));
  assert.ok(bel.length <= 4, `Beluga should only offer its special liveries (${bel.join(",")})`);
  const mil = liveriesFor(mrtt).map((l) => l.id);
  assert.ok(mil.every((id) => id.startsWith("mrtt_") || id === "blank"), mil.join(","));
  // Each aircraft resolves a default livery.
  for (const ac of aircraftList) {
    const l = liveriesFor(ac)[0];
    assert.ok(l, `${ac.id} has no liveries`);
    assert.ok(getLivery(l.id));
  }
});

test("custom liveries are appended for every aircraft", () => {
  const custom = [{ id: "custom_1", name: "My Livery", dataUrl: "data:image/png;base64,AAAA" }];
  const list = liveriesFor(getAircraft("b737-800"), custom);
  const mine = list.find((l) => l.id === "custom_1");
  assert.ok(mine);
  assert.equal(mine.custom, true);
  assert.equal(mine.customImage, custom[0].dataUrl);
  assert.equal(mine.group, "custom");
});

test("airports: major fields present and runways resolvable", () => {
  assert.ok(airports.length >= 500, `only ${airports.length} airports`);
  assert.equal(new Set(airports.map((a) => a.icao)).size, airports.length);
  for (const code of ["LFPG", "KJFK", "EGLL", "KLAX", "RJTT", "WSSS", "OMDB", "EHAM", "YSSY", "KSFO"]) {
    const a = getAirport(code);
    assert.ok(a, `missing airport ${code}`);
    const ends = listRunwayEnds(a);
    assert.ok(ends.length >= 2, `${code} has no runway ends`);
    for (const e of ends) {
      assert.ok(Math.abs(e.lat) <= 90 && Math.abs(e.lon) <= 180, `${code} runway ${e.ident} position`);
      assert.ok(e.lengthFt > 1500 && e.heading >= 0 && e.heading <= 360, `${code} runway ${e.ident} geometry`);
    }
    const pref = pickPreferredRunway(a, 270, 15);
    assert.ok(pref && pref.ident, `${code} preferred runway`);
    const resolved = resolveRunway(a, pref);
    assert.equal(resolved.ident, pref.ident);
    const ils = ilsInfo(a, resolved);
    assert.ok(ils.frequency > 108 && ils.frequency < 118, `${code} ILS frequency`);
  }
});

test("runway preference favours the headwind end", () => {
  const a = getAirport("LFPG");
  // Find the longest runway and check both ends against a strong wind along its heading.
  const ends = listRunwayEnds(a);
  const longest = ends[0];
  const rwy = a.runways.find((r) => String(r.id) === String(longest.runwayId));
  const le = rwy.le, he = rwy.he;
  const intoLe = pickPreferredRunway(a, le.heading, 25);
  assert.equal(intoLe.ident, le.ident, `wind from ${le.heading} should favour ${le.ident}`);
  const intoHe = pickPreferredRunway(a, he.heading, 25);
  assert.equal(intoHe.ident, he.ident, `wind from ${he.heading} should favour ${he.ident}`);
});

test("searchAirports finds airports by ICAO, IATA, city and name", () => {
  assert.equal(searchAirports("LFPG")[0].icao, "LFPG");
  assert.equal(searchAirports("CDG")[0].icao, "LFPG");
  assert.equal(searchAirports("JFK")[0].icao, "KJFK");
  assert.ok(searchAirports("London").some((a) => a.icao === "EGLL"));
  assert.ok(searchAirports("heathrow").some((a) => a.icao === "EGLL"));
  assert.ok(searchAirports("").length >= 10);
  assert.equal(searchAirports("ZZZZZZ").length, 0);
});

test("featured routes and geo helpers are consistent", () => {
  assert.ok(FEATURED_ROUTES.length >= 6);
  for (const r of FEATURED_ROUTES) {
    const dep = getAirport(r.dep), arr = getAirport(r.arr);
    assert.ok(dep && arr, `featured route ${JSON.stringify(r)} references a missing airport`);
    assert.notEqual(dep.icao, arr.icao);
    assert.ok(distanceBetween(dep, arr) > 100);
  }
  const cdg = getAirport("LFPG"), jfk = getAirport("KJFK");
  const nm = distanceBetween(cdg, jfk) / 1.852; // distanceBetween returns kilometres
  assert.ok(nm > 3100 && nm < 3300, `CDG-JFK distance ${nm} NM`);
  const brg = bearingBetween(cdg, jfk);
  assert.ok(brg > 280 && brg < 320, `CDG-JFK bearing ${brg}`);
});
