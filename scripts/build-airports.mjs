#!/usr/bin/env node
/**
 * Builds the bundled OurAirports extraction used by RMFS.
 *
 * Source: https://ourairports.com/data/ (public domain, updated daily)
 * Files: airports.csv, runways.csv, airport-frequencies.csv
 *
 * Usage: node scripts/build-airports.mjs
 * The raw CSV files are cached in .cache/ourairports and are not committed.
 */
import { createWriteStream } from "node:fs";
import { mkdir, readFile, writeFile, access } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const CACHE = path.join(ROOT, ".cache", "ourairports");
const OUT = path.join(ROOT, "src", "data", "airports.json");
const BASE = "https://davidmegginson.github.io/ourairports-data/";
const FILES = ["airports.csv", "runways.csv", "airport-frequencies.csv", "navaids.csv"];

/** Minimal RFC-4180 CSV parser (handles quoted fields with commas and escaped quotes). */
function parseCSV(text) {
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          quoted = false;
        }
      } else {
        field += c;
      }
    } else if (c === '"') {
      quoted = true;
    } else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n") {
      row.push(field);
      field = "";
      if (row.length > 1 || row[0] !== "") rows.push(row);
      row = [];
    } else if (c !== "\r") {
      field += c;
    }
  }
  if (field.length || row.length) {
    row.push(field);
    rows.push(row);
  }
  const header = rows.shift();
  return rows.map((r) => {
    const o = {};
    for (let i = 0; i < header.length; i++) o[header[i]] = r[i] ?? "";
    return o;
  });
}

async function exists(p) {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

async function ensureData() {
  await mkdir(CACHE, { recursive: true });
  for (const file of FILES) {
    const dest = path.join(CACHE, file);
    if (await exists(dest)) continue;
    process.stdout.write(`Downloading ${file}… `);
    const res = await fetch(BASE + file);
    if (!res.ok) throw new Error(`Failed to download ${file}: HTTP ${res.status}`);
    await pipeline(Readable.fromWeb(res.body), createWriteStream(dest));
    console.log("ok");
  }
}

function num(v, digits = 6) {
  if (v === "" || v == null) return null;
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return Number(n.toFixed(digits));
}

function bearing(lat1, lon1, lat2, lon2) {
  const toRad = Math.PI / 180;
  const φ1 = lat1 * toRad;
  const φ2 = lat2 * toRad;
  const Δλ = (lon2 - lon1) * toRad;
  const y = Math.sin(Δλ) * Math.cos(φ2);
  const x = Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(Δλ);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

function normFreqType(type) {
  const t = (type || "").toUpperCase();
  if (t.startsWith("ILS")) return "ILS";
  if (t.includes("TWR") || t.includes("TOWER")) return "TWR";
  if (t.includes("GND") || t.includes("GROUND")) return "GND";
  if (t.includes("ATIS") || t.includes("D-ATIS")) return "ATIS";
  if (t.includes("APP") || t.includes("DEP") || t.includes("APRON") || t.includes("DIRECTOR")) return "APP";
  if (t.includes("CTAF") || t.includes("UNICOM") || t.includes("MULTICOM")) return "UNICOM";
  return type || "OTHER";
}

async function main() {
  await ensureData();
  const [airportsCsv, runwaysCsv, freqsCsv, navaidsCsv] = await Promise.all(
    ["airports.csv", "runways.csv", "airport-frequencies.csv", "navaids.csv"].map((f) =>
      readFile(path.join(CACHE, f), "utf8")
    )
  );

  const allAirports = parseCSV(airportsCsv);
  const allRunways = parseCSV(runwaysCsv);
  const allFreqs = parseCSV(freqsCsv);
  const allNavaids = parseCSV(navaidsCsv);

  const runwaysByIdent = new Map();
  for (const r of allRunways) {
    const len = num(r.length_ft, 0) ?? 0;
    const closed = r.closed === "1";
    const rec = {
      id: r.id,
      lengthFt: len,
      widthFt: num(r.width_ft, 0) ?? 0,
      surface: r.surface || "UNK",
      lighted: r.lighted === "1",
      closed,
      le: {
        ident: r.le_ident || "",
        lat: num(r.le_latitude_deg),
        lon: num(r.le_longitude_deg),
        elevFt: num(r.le_elevation_ft, 0),
        heading: num(r.le_heading_degT, 0),
        displacedFt: num(r.le_displaced_threshold_ft, 0) ?? 0,
      },
      he: {
        ident: r.he_ident || "",
        lat: num(r.he_latitude_deg),
        lon: num(r.he_longitude_deg),
        elevFt: num(r.he_elevation_ft, 0),
        heading: num(r.he_heading_degT, 0),
        displacedFt: num(r.he_displaced_threshold_ft, 0) ?? 0,
      },
    };
    if (!runwaysByIdent.has(r.airport_ident)) runwaysByIdent.set(r.airport_ident, []);
    runwaysByIdent.get(r.airport_ident).push(rec);
  }

  const freqsByIdent = new Map();
  for (const f of allFreqs) {
    const mhz = num(f.frequency_mhz, 3);
    // Drop malformed rows (e.g. 36 MHz APP entries) that occasionally appear in the open dataset.
    if (!mhz || mhz < 108 || mhz > 137.5) continue;
    if (!freqsByIdent.has(f.airport_ident)) freqsByIdent.set(f.airport_ident, []);
    freqsByIdent.get(f.airport_ident).push({
      type: normFreqType(f.type),
      desc: f.description || f.type || "",
      mhz,
    });
  }

  // Keep our own runway list, then dedupe / clean.
  for (const [ident, rwys] of runwaysByIdent) {
    for (const r of rwys) {
      // fill missing runway-end coordinates from the opposite end + heading/length
      if ((r.le.lat == null || r.le.lon == null) && r.he.lat != null && r.he.lon != null && r.le.heading != null) {
        const d = (r.lengthFt * 0.3048) / 6371000;
        const brg = (r.he.heading + 180) * (Math.PI / 180);
        const φ1 = (r.he.lat * Math.PI) / 180;
        const λ1 = (r.he.lon * Math.PI) / 180;
        const φ2 = Math.asin(Math.sin(φ1) * Math.cos(d) + Math.cos(φ1) * Math.sin(d) * Math.cos(brg));
        const λ2 = λ1 + Math.atan2(Math.sin(brg) * Math.sin(d) * Math.cos(φ1), Math.cos(d) - Math.sin(φ1) * Math.sin(φ2));
        r.le.lat = Number(((φ2 * 180) / Math.PI).toFixed(6));
        r.le.lon = Number(((λ2 * 180) / Math.PI).toFixed(6));
      }
      if (r.le.heading == null && r.le.lat != null && r.he.lat != null) {
        r.le.heading = Number(bearing(r.le.lat, r.le.lon, r.he.lat, r.he.lon).toFixed(0)) % 360;
      }
      if (r.he.heading == null && r.le.heading != null) r.he.heading = (r.le.heading + 180) % 360;
      if (r.he.lat == null && r.le.lat != null) {
        // derive the far threshold too (needed by the 3D renderer)
        const d = (r.lengthFt * 0.3048) / 6371000;
        const brg = r.le.heading * (Math.PI / 180);
        const φ1 = (r.le.lat * Math.PI) / 180;
        const λ1 = (r.le.lon * Math.PI) / 180;
        const φ2 = Math.asin(Math.sin(φ1) * Math.cos(d) + Math.cos(φ1) * Math.sin(d) * Math.cos(brg));
        const λ2 = λ1 + Math.atan2(Math.sin(brg) * Math.sin(d) * Math.cos(φ1), Math.cos(d) - Math.sin(φ1) * Math.sin(φ2));
        r.he.lat = Number(((φ2 * 180) / Math.PI).toFixed(6));
        r.he.lon = Number(((λ2 * 180) / Math.PI).toFixed(6));
      }
    }
    runwaysByIdent.set(ident, rwys.filter((r) => r.lengthFt >= 1000));
  }

  // Navaids near airports (ILS / VOR / DME / NDB) — real frequencies.
  const navaidsByIcao = new Map();
  const navRows = [];
  for (const n of allNavaids) {
    const lat = num(n.latitude_deg);
    const lon = num(n.longitude_deg);
    const mhz = num(n.frequency_khz, 1);
    if (lat == null || lon == null || mhz == null) continue;
    const nav = { ident: n.ident, name: n.name, type: n.type, lat, lon, mhz: mhz / 1000, elevFt: num(n.elevation_ft, 0) };
    navRows.push(nav);
    const assoc = n.associated_airport || "";
    if (assoc) {
      if (!navaidsByIcao.has(assoc)) navaidsByIcao.set(assoc, []);
      navaidsByIcao.get(assoc).push(nav);
    }
  }

  // Select a rich global set: every airport with scheduled service + IATA + a 1,500 m runway,
  // every large airport, and all airports referenced by our quick-start / planner hotspots.
  const selected = [];
  for (const a of allAirports) {
    const type = a.type;
    const rwys = (runwaysByIdent.get(a.ident) || []).filter((r) => !r.closed);
    const longest = Math.max(0, ...rwys.map((r) => r.lengthFt));
    const scheduled = a.scheduled_service === "yes";
    const iata = a.iata_code || "";
    const icao = a.icao_code || a.ident;
    const keep =
      type === "large_airport" ||
      (scheduled && iata && longest >= 5000) ||
      (type === "medium_airport" && iata && longest >= 6500) ||
      (a.ident === icao && scheduled && longest >= 6000);
    if (!keep || !rwys.length) continue;
    const freqs = freqsByIdent.get(a.ident) || [];
    selected.push({
      id: a.ident,
      icao,
      iata,
      name: a.name,
      city: a.municipality || "",
      country: a.iso_country || "",
      region: a.iso_region || "",
      type,
      lat: num(a.latitude_deg),
      lon: num(a.longitude_deg),
      elevFt: num(a.elevation_ft, 0) ?? 0,
      runways: rwys
        .filter((r) => r.le.lat != null && r.he.lat != null)
        .sort((x, y) => y.lengthFt - x.lengthFt)
        .map((r) => ({
          id: r.id,
          lengthFt: r.lengthFt,
          widthFt: r.widthFt,
          surface: r.surface,
          lighted: r.lighted,
          le: r.le,
          he: r.he,
        })),
      freq: freqs.slice(0, 12).map((f) => [f.type, f.desc, f.mhz]),
      nav: (navaidsByIcao.get(a.ident) || []).slice(0, 8).map((n) => [n.ident, n.name, n.type, n.mhz, n.lat, n.lon]),
    });
  }

  // Rank: large hubs first, then longest runways. Cap to keep the bundle lean (≈700 airports).
  selected.sort((a, b) => {
    const score = (x) =>
      (x.type === "large_airport" ? 1e9 : 0) +
      Math.max(0, ...x.runways.map((r) => r.lengthFt)) * 100 +
      x.runways.length * 50000 +
      (x.iata ? 1000 : 0);
    return score(b) - score(a);
  });
  const MAX_AIRPORTS = 760;
  const finalSet = selected.slice(0, MAX_AIRPORTS);
  // Guarantee a few key airports are present for quick starts.
  const mustHave = ["LFPG", "KJFK", "EGLL", "KLAX", "RJTT", "WSSS", "OMDB", "EHAM", "LEMD", "LIRF", "YSSY", "KSFO", "KATL", "EDDF", "LSZH", "VHHH", "KSEA", "CYYZ", "SBGR", "FAOR", "KORD", "KDEN", "KDFW", "KIAH", "KPHX", "KSEA", "KLAX", "KSAN", "PHNL", "PANC", "CYYV", "CYUL", "MMMX", "SKBO", "SCEL", "SAEZ", "NZAA", "YBBN", "YMML", "RJAA", "RJBB", "RCTP", "RKSI", "ZGGG", "ZSPD", "ZBAA", "VIDP", "VABB", "VOMM", "VGHS", "VTBS", "WIII", "RPLL", "WMKK", "WIII", "OEJN", "OTHH", "LLBG", "LTFM", "UGGG", "HAAB", "HKJK", "GMMN", "HECA", "DTTA", "LPPT", "EIDW", "BIKF", "ENGM", "ESSA", "EFHK", "EVRA", "EPWA", "LKPR", "LOWW", "LSGG", "LIMC", "LOWI", "LEBL", "LEPA", "LEMG", "LEZL", "LFMN", "LFLL", "LFPO", "LFBO", "EDDM", "EDDL", "EDDH", "EGKK", "EGCC", "EGPH", "EGPF", "EGBB", "EGSS", "EHAM"];
  const present = new Set(finalSet.map((a) => a.icao));
  const byIcao = new Map();
  for (const a of allAirports) byIcao.set(a.icao_code || a.ident, a);
  for (const code of mustHave) {
    if (present.has(code)) continue;
    const existing = selected.find((a) => a.icao === code);
    if (existing) {
      finalSet.push(existing);
      present.add(code);
    }
  }

  finalSet.sort((a, b) => a.icao.localeCompare(b.icao));
  const payload = {
    meta: {
      source: "OurAirports",
      sourceUrl: "https://ourairports.com/data/",
      license: "Public Domain (CC0)",
      generatedAt: new Date().toISOString(),
      count: finalSet.length,
      note: "Airports, runways and frequencies extracted from the OurAirports open dataset.",
    },
    airports: finalSet,
  };
  await mkdir(path.dirname(OUT), { recursive: true });
  await writeFile(OUT, JSON.stringify(payload));
  console.log(`Wrote ${finalSet.length} airports to ${path.relative(ROOT, OUT)} (${(JSON.stringify(payload).length / 1024).toFixed(0)} KB)`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
