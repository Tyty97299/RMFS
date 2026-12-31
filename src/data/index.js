import aircraftData from "./aircraft.json" with { type: "json" };
import liveriesData from "./liveries.json" with { type: "json" };
import airportsData from "./airports.json" with { type: "json" };
import { wrap180, wrap360, initialBearing } from "../sim/geo.js";

export const aircraftList = aircraftData.aircraft;
export const liveries = liveriesData.liveries;
export const airports = airportsData.airports;
export const airportsMeta = airportsData.meta;
export const liveriesMeta = liveriesData.meta;

const aircraftMap = new Map(aircraftList.map((a) => [a.id, a]));
const liveryMap = new Map(liveries.map((l) => [l.id, l]));
const airportMap = new Map();
for (const a of airports) {
  airportMap.set(a.icao, a);
  if (a.iata) airportMap.set(a.iata, a);
  airportMap.set(a.id, a);
}

export function getAircraft(id) {
  return aircraftMap.get(id) || aircraftList[0];
}
export function getLivery(id) {
  return liveryMap.get(id) || liveries.find((l) => l.id === "blank");
}
export function getAirport(code) {
  if (!code) return null;
  const c = String(code).trim().toUpperCase();
  return airportMap.get(c) || airports.find((a) => a.name.toUpperCase().includes(c)) || null;
}
export function requireAirport(code, fallback = "LFPG") {
  return getAirport(code) || getAirport(fallback) || airports[0];
}

/** Liveries compatible with an aircraft, including imported community liveries. */
export function liveriesFor(aircraft, customLiveries = []) {
  const isBeluga = aircraft.id === "a330-belugaxl";
  const isMrtt = aircraft.id === "a330-mrtt";
  const isBcf = aircraft.id === "b737-800";
  const isFreighter = aircraft.role === "freighter";
  const base = liveries.filter((l) => {
    if (!l.families.includes(aircraft.family)) return false;
    if (isBeluga) return l.id === "beluga_whale" || l.id === "blank" || l.id === "airbus_house";
    if (isMrtt) return l.id.startsWith("mrtt_") || l.id === "blank";
    if (isFreighter) return (l.cargo && l.roles.includes("freighter")) || l.id === "airbus_house" || l.id === "boeing_house" || l.id === "blank";
    if (isBcf) return !(l.group === "special") && (l.roles.includes("passenger") || (l.cargo && l.roles.includes("freighter")) || l.group === "factory");
    return !l.cargo && !l.group.includes("special") && (l.roles.includes("passenger") || l.group === "factory") && l.id !== "beluga_whale" && !l.id.startsWith("mrtt_");
  });
  // Put house / blank at the end, carriers first, and keep unique ids.
  const order = { airline: 0, cargo: 1, factory: 2, special: 3 };
  const out = base.slice().sort((a, b) => (order[a.group] ?? 9) - (order[b.group] ?? 9));
  for (const c of customLiveries || []) {
    if (!c || !c.id) continue;
    out.push({
      id: c.id, name: c.name || "Custom Livery", short: c.name || "CUSTOM", style: "custom",
      mark: "CUSTOM", colors: { base: "#f4f6f8", belly: "#d9dde3", stripe: "#c9cdd2", tail: "#334155", tail2: "#94a3b8", accent: "#ffffff", title: "#334155", engine: "#475569", winglet: "#334155" },
      families: ["A330", "B737"], roles: ["passenger", "freighter", "tanker", "oversized"], cargo: false, group: "custom", custom: true, customImage: c.dataUrl,
    });
  }
  return out.length ? out : liveries.filter((l) => l.id === "blank");
}

/** All usable runway ends for an airport, longest first. */
export function listRunwayEnds(airport) {
  const ends = [];
  // Skip helipads and short strips (under 2,000 ft) that airliners cannot use.
  const usable = (airport.runways || []).filter((r) => r.lengthFt >= 2000);
  const runways = usable.length ? usable : (airport.runways || []);
  for (const rwy of runways) {
    for (const end of ["le", "he"]) {
      const e = rwy[end];
      if (!e || e.lat == null || e.lon == null) continue;
      ends.push({
        runwayId: rwy.id, lengthFt: rwy.lengthFt, widthFt: rwy.widthFt, surface: rwy.surface, lighted: rwy.lighted,
        end, ident: e.ident || (end === "le" ? rwy.le.ident : rwy.he.ident), heading: e.heading ?? 0, lat: e.lat, lon: e.lon,
        elevFt: e.elevFt ?? airport.elevFt, displacedFt: e.displacedFt ?? 0, oppIdent: end === "le" ? rwy.he.ident : rwy.le.ident,
      });
    }
  }
  return ends.sort((a, b) => b.lengthFt - a.lengthFt);
}

/** Pick the best runway end for the wind (headwind preferred, then longest). */
export function pickPreferredRunway(airport, windDirDeg = 0, windSpeedKt = 0) {
  const ends = listRunwayEnds(airport);
  if (!ends.length) return null;
  let best = ends[0], bestScore = -Infinity;
  for (const e of ends) {
    const headwind = (windSpeedKt || 0) * Math.cos(((windDirDeg - e.heading) * Math.PI) / 180);
    const score = (windSpeedKt > 3 ? headwind * 20 : 0) + (e.lengthFt / 1000) * 0.45 + (e.lighted ? 0.4 : 0);
    if (score > bestScore) { bestScore = score; best = e; }
  }
  const e = best;
  const headwind = (windSpeedKt || 0) * Math.cos(((windDirDeg - e.heading) * Math.PI) / 180);
  const crosswind = (windSpeedKt || 0) * Math.sin(((windDirDeg - e.heading) * Math.PI) / 180);
  return { ...e, headwindKt: headwind, crosswindKt: crosswind };
}

/** Find the runway object + end matching a selected runway end. */
export function resolveRunway(airport, runwayEnd) {
  if (!runwayEnd) return pickPreferredRunway(airport, 0, 0);
  const rwy = (airport.runways || []).find((r) => String(r.id) === String(runwayEnd.runwayId));
  if (!rwy) return pickPreferredRunway(airport, 0, 0);
  const end = runwayEnd.end === "he" ? "he" : "le";
  const e = rwy[end];
  return {
    runwayId: rwy.id, end, ident: e.ident, heading: e.heading, lengthFt: rwy.lengthFt, widthFt: rwy.widthFt,
    surface: rwy.surface, lighted: rwy.lighted, lat: e.lat, lon: e.lon, elevFt: e.elevFt ?? airport.elevFt,
    runway: rwy,
  };
}

export function searchAirports(query, limit = 12) {
  const q = String(query || "").trim().toUpperCase();
  if (!q) {
    return airports
      .filter((a) => ["LFPG", "KJFK", "EGLL", "KLAX", "RJTT", "WSSS", "OMDB", "EHAM", "LEMD", "LIRF", "YSSY", "KSFO", "KATL", "EDDF", "LSZH", "VHHH"].includes(a.icao))
      .sort((a, b) => ["LFPG", "KJFK", "EGLL", "KLAX", "RJTT"].indexOf(a.icao) - ["LFPG", "KJFK", "EGLL", "KLAX", "RJTT"].indexOf(b.icao))
      .slice(0, limit);
  }
  const scored = [];
  for (const a of airports) {
    let score = 0;
    if (a.icao === q || a.iata === q) score = 100;
    else if (a.icao.startsWith(q) || a.iata.startsWith(q)) score = 70;
    else if (a.name.toUpperCase().startsWith(q) || (a.city || "").toUpperCase().startsWith(q)) score = 55;
    else if (a.name.toUpperCase().includes(q) || (a.city || "").toUpperCase().includes(q)) score = 30;
    if (score > 0) {
      score += (a.type === "large_airport" ? 8 : 0) + Math.min(10, Math.max(0, ...a.runways.map((r) => r.lengthFt)) / 1500);
      scored.push({ a, score });
    }
  }
  scored.sort((x, y) => y.score - x.score);
  return scored.slice(0, limit).map((x) => x.a);
}

/** Frequency helpers. freq entries are [type, description, mhz]. */
export function getFrequencies(airport, type) {
  return (airport.freq || []).filter((f) => (type ? f[0] === type : true));
}
export function primaryFrequency(airport, type, fallback) {
  const list = getFrequencies(airport, type);
  return list.length ? list[0][2] : fallback;
}
export function ilsInfo(airport, runwayEnd) {
  // OurAirports does not map ILS to a runway; use a real ILS frequency when listed, otherwise the standard test value.
  const ils = getFrequencies(airport, "ILS");
  const rwyHdg = runwayEnd?.heading ?? 0;
  const ident = ["I", "I", "I"][0] + (runwayEnd?.ident || "RW").replace(/[^A-Z0-9]/g, "").slice(0, 2);
  return {
    frequency: ils.length ? ils[0][2] : 110.3,
    course: rwyHdg,
    ident: ils.length ? (airport.nav?.[0]?.[0] || ident) : ident,
    glideSlopeDeg: 3.0,
    source: ils.length ? "OurAirports frequency" : "Standard 110.30 (sim)",
  };
}

export function airportTitle(a) {
  return `${a.icao}${a.iata ? ` / ${a.iata}` : ""} · ${a.city || a.name}`;
}
export function distanceBetween(a, b) {
  const R = 6371.0088;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLon = ((b.lon - a.lon) * Math.PI) / 180;
  const p1 = (a.lat * Math.PI) / 180, p2 = (b.lat * Math.PI) / 180;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}
export function bearingBetween(a, b) {
  return initialBearing(a.lat, a.lon, b.lat, b.lon);
}
export { wrap180, wrap360 };

/** Default quick-start cities used by the planner chips. */
export const FEATURED_ROUTES = [
  { dep: "LFPG", arr: "KJFK", label: "Paris → New York", sub: "AF 006 · A330-300" },
  { dep: "EGLL", arr: "KJFK", label: "London → New York", sub: "BA 117 · A330-300" },
  { dep: "KLAX", arr: "RJTT", label: "Los Angeles → Tokyo", sub: "JL 61 · 737 trans-Pacific hop" },
  { dep: "OMDB", arr: "WSSS", label: "Dubai → Singapore", sub: "EK 404 · A330-900neo" },
  { dep: "KJFK", arr: "KLAX", label: "New York → Los Angeles", sub: "AA 1 · A330-200" },
  { dep: "EHAM", arr: "LFPG", label: "Amsterdam → Paris", sub: "KL 1227 · 737-800" },
];
