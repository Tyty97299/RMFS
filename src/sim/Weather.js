/**
 * Live METAR / TAF from the free, keyless NOAA Aviation Weather Center API.
 * Falls back to deterministic simulated weather when offline. All values are stored
 * in aviation units: wind knots, altitude feet, temperature Celsius, QNH hPa.
 */
import { Bridge } from "../native/Bridge.js";

const CACHE_PREFIX = "rmfs.weather.v1.";
const CACHE_TTL = 10 * 60 * 1000;
const API = "https://aviationweather.gov/api/data";
const DEV = typeof import.meta !== "undefined" && !!import.meta.env?.DEV;

/**
 * Fetch JSON text from an AWC URL. The iOS app routes through the native URLSession
 * bridge because WKWebView enforces CORS; the Vite dev server proxies /awc for browsers.
 */
async function fetchAwc(url, timeoutMs) {
  if (Bridge.isNative) return Bridge.fetchText(url, timeoutMs);
  // In dev/preview always use the Vite proxy; in a plain production web page use the direct URL.
  const candidates = DEV && url.startsWith(API) ? [url.replace(API, "/awc")] : [url];
  let lastErr = null;
  for (const u of candidates) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(u, { signal: ctrl.signal, headers: { Accept: "application/json" } });
      clearTimeout(timer);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.text();
    } catch (err) {
      clearTimeout(timer);
      lastErr = err;
    }
  }
  throw lastErr || new Error("Weather fetch failed");
}

function hashStr(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

function cloudToPct(cover) {
  switch ((cover || "").toUpperCase()) {
    case "SKC": case "CLR": case "NCD": case "NSC": case "CAVOK": return 0;
    case "FEW": return 16;
    case "SCT": return 42;
    case "BKN": return 78;
    case "OVC": case "VV": return 100;
    default: return 25;
  }
}

function flightCategory(ceilingFt, visKm) {
  const sm = visKm / 1.60934;
  if (ceilingFt < 500 || sm < 1) return "LIFR";
  if (ceilingFt < 1000 || sm < 3) return "IFR";
  if (ceilingFt < 3000 || sm < 5) return "MVFR";
  return "VFR";
}

function visibilityFromMetar(raw, fallback) {
  if (!raw) return fallback;
  const m = raw.match(/\s(\d{4})\s/);
  if (m) return Number(m[1]) >= 9999 ? 10 : Math.max(0.2, Number(m[1]) / 1000);
  const cavok = /\bCAVOK\b/.test(raw);
  if (cavok) return 10;
  const sm = raw.match(/\s(\d{1,2}(?:\/\d)?)SM\b/);
  if (sm) {
    const parts = sm[1].split("/");
    const v = parts.length === 2 ? Number(parts[0]) / Number(parts[1]) : Number(sm[1]);
    return v * 1.60934;
  }
  return fallback;
}

function weatherPhenomena(raw = "") {
  const body = raw.replace(/^.*?\b\d{6}Z\s/, "");
  // METAR groups are separated by spaces; +/- intensity prefixes are not word characters, so match on whitespace.
  if (/(?:^|\s)(?:\+?TS(?:RA|GR|SN)?|TSRA|TSGR|TSSN)(?=\s|$)/.test(body)) return { precip: 0.95, type: "thunderstorm", label: "Thunderstorm" };
  if (/(?:^|\s)\+(?:RA|SHRA|SN|SHSN|DZ|FZRA)(?=\s|$)/.test(body)) return { precip: 0.85, type: /SN/.test(body) ? "snow" : "heavy rain", label: /SN/.test(body) ? "Heavy snow" : "Heavy rain" };
  if (/(?:^|\s)-(?:RA|SHRA|SN|SHSN|DZ|FZRA)(?=\s|$)/.test(body)) return { precip: 0.3, type: /SN/.test(body) ? "snow" : "rain", label: /SN/.test(body) ? "Light snow" : "Light rain" };
  if (/(?:^|\s)(?:SHRA|RA|DZ|FZRA)(?=\s|$)/.test(body)) return { precip: 0.55, type: "rain", label: "Rain showers" };
  if (/(?:^|\s)(?:SHSN|SN)(?=\s|$)/.test(body)) return { precip: 0.5, type: "snow", label: "Snow" };
  if (/(?:^|\s)(?:FG|MIFG|BCFG)(?=\s|$)/.test(body)) return { precip: 0.05, type: "fog", label: "Fog" };
  if (/(?:^|\s)(?:BR|HZ)(?=\s|$)/.test(body)) return { precip: 0.02, type: "haze", label: /HZ/.test(body) ? "Haze" : "Mist" };
  return { precip: 0, type: "none", label: "Dry" };
}

export function parseMetarJson(entry, tafText = null) {
  const raw = entry.rawOb || "";
  // Wind comes from the JSON fields when present, else from the raw METAR group (e.g. 27012G20KT / VRB03KT).
  const rawWind = raw.match(/\b(\d{3}|VRB)(\d{2,3})(?:G(\d{2,3}))?KT\b/);
  let wdirRaw = entry.wdir;
  if (wdirRaw == null && rawWind) wdirRaw = rawWind[1] === "VRB" ? "VRB" : Number(rawWind[1]);
  const wdirNum = typeof wdirRaw === "number" ? wdirRaw : Number(wdirRaw);
  const windDirDeg = Number.isFinite(wdirNum) ? ((wdirNum % 360) + 360) % 360 : 0;
  const windSpeedKt = entry.wspd != null ? Number(entry.wspd) || 0 : rawWind ? Number(rawWind[2]) : 0;
  const gustRaw = entry.wgst != null ? Number(entry.wgst) : rawWind && rawWind[3] ? Number(rawWind[3]) : 0;
  const windGustKt = Math.max(windSpeedKt, Number.isFinite(gustRaw) ? gustRaw : 0);
  const visRaw = entry.visib;
  let visKm;
  if (typeof visRaw === "string" && visRaw.includes("+")) visKm = 10;
  else if (typeof visRaw === "number") visKm = visRaw * 1.60934; // AWC returns statute miles
  else visKm = visibilityFromMetar(raw, 10);
  const rawVisKm = visibilityFromMetar(raw, null);
  visKm = rawVisKm != null ? rawVisKm : visKm;
  let tempC = Number(entry.temp), dewC = Number(entry.dewp);
  if (!Number.isFinite(tempC)) {
    const t = raw.match(/\s(M?\d{2})\/(M?\d{2})\s/);
    if (t) { tempC = Number(t[1].replace("M", "-")); dewC = Number(t[2].replace("M", "-")); }
  }
  if (!Number.isFinite(tempC)) tempC = 15;
  if (!Number.isFinite(dewC)) dewC = Math.max(-20, tempC - 4);
  let qnhHpa = Number(entry.altim);
  if (!Number.isFinite(qnhHpa) || qnhHpa <= 0) {
    const q = raw.match(/\bQ(\d{4})\b/);
    qnhHpa = q ? Number(q[1]) : 1013;
  }
  if (qnhHpa > 0 && qnhHpa < 200) qnhHpa = qnhHpa; // already hPa
  if (qnhHpa > 800 && qnhHpa < 1100) { /* hPa */ }
  else if (qnhHpa > 2500) qnhHpa = qnhHpa / 100; // inHg*100 → hPa? guard
  const clouds = (entry.clouds || []).filter((c) => c && c.cover).map((c) => ({ cover: c.cover, baseFt: Number(c.base) || 0 }));
  let coverPct = clouds.length ? Math.max(...clouds.map((c) => cloudToPct(c.cover))) : (entry.cover ? cloudToPct(entry.cover) : 0);
  if (/CAVOK/.test(raw)) coverPct = Math.min(coverPct, 10);
  const ceilings = clouds.filter((c) => ["BKN", "OVC", "VV"].includes(c.cover)).map((c) => c.baseFt).filter((b) => b > 0);
  const lowestCloud = clouds.filter((c) => c.baseFt > 0).map((c) => c.baseFt).sort((a, b) => a - b)[0];
  const ceilingFt = ceilings.length ? Math.min(...ceilings) : null;
  const cloudBaseFt = lowestCloud || (coverPct < 20 ? 12000 : coverPct < 50 ? 6000 : 3500);
  // Convert cloud heights above ground to approximate MSL visibility for the 3D layer; physics only needs AGL.
  const phen = weatherPhenomena(raw);
  const gustSpread = windGustKt - windSpeedKt;
  const turbulence = Math.max(0.02, Math.min(0.85, windSpeedKt / 45 + gustSpread / 18 + phen.precip * 0.25 + (coverPct > 75 ? 0.06 : 0)));
  const catCeiling = ceilingFt ?? 15000;
  const category = flightCategory(catCeiling, visKm);
  const wx = entry.wxString || "";
  const rawOb = raw;
  return {
    source: "LIVE METAR",
    icao: entry.icaoId || "",
    stationName: entry.name || "",
    obsTime: entry.reportTime || entry.obsTime || new Date().toISOString(),
    rawMetar: rawOb,
    rawTaf: tafText || "",
    windDirDeg, windSpeedKt, windGustKt, windVariable: wdirRaw === "VRB",
    visibilityKm: Math.max(0.1, visKm),
    clouds, cloudCoverPct: coverPct, cloudBaseFt, ceilingFt,
    tempC, dewC, qnhHpa: Math.round(qnhHpa * 10) / 10,
    precip: phen.precip, precipType: phen.type, weatherLabel: phen.label || wx || "Dry",
    turbulence, flightCategory: category,
    altimeterInHg: Math.round((qnhHpa * 0.02953) * 100) / 100,
    fetchedAt: Date.now(),
  };
}

export function syntheticWeather(airport, seedOffset = 0) {
  const seed = hashStr(`${airport.icao || airport.id}-${new Date().toISOString().slice(0, 10)}-${seedOffset}`);
  const rnd = (n) => (seed % n);
  const dirs = [240, 270, 220, 300, 90, 140, 180, 260, 250, 280, 310, 200, 70, 160];
  const windDirDeg = dirs[rnd(dirs.length)];
  const windSpeedKt = 3 + rnd(16);
  const windGustKt = windSpeedKt + (rnd(5) === 0 ? 5 + rnd(9) : 0);
  const temps = [8, 12, 15, 18, 21, 24, 6, 11, 17, 20, 4, 14];
  const tempC = temps[rnd(temps.length)];
  const dewC = tempC - 1 - rnd(7);
  const qnhHpa = 995 + rnd(30);
  const cloudCoverPct = [0, 16, 42, 42, 78, 16, 0, 100][rnd(8)];
  const visKm = cloudCoverPct >= 100 ? 7 + rnd(6) : 10 + rnd(10) / 3;
  const cloudBaseFt = [2500, 3500, 4500, 6000, 9000, 12000][rnd(6)];
  const cloudCover = cloudCoverPct >= 100 ? "OVC" : cloudCoverPct >= 70 ? "BKN" : cloudCoverPct >= 35 ? "SCT" : cloudCoverPct > 0 ? "FEW" : "CAVOK";
  const phen = [0, 0, 0, 0, 1][rnd(5)] ? { precip: 0.5, type: "rain", label: "Rain showers" } : { precip: 0, type: "none", label: "Dry" };
  const raw = `RMFS SIM ${airport.icao} ${String(windDirDeg).padStart(3, "0")}${String(windSpeedKt).padStart(2, "0")}${windGustKt > windSpeedKt ? `G${String(windGustKt).padStart(2, "0")}` : ""}KT ${String(Math.min(9999, Math.round(visKm * 1000))).padStart(4, "0")} ${cloudCover}${String(cloudBaseFt).padStart(5, "0")} ${String(Math.round(tempC)).padStart(2, "0")}/${String(Math.round(dewC)).padStart(2, "0")} Q${Math.round(qnhHpa)}`;
  const turbulence = Math.max(0.05, Math.min(0.6, windSpeedKt / 45 + (windGustKt - windSpeedKt) / 15 + phen.precip * 0.2));
  return {
    source: "SIMULATED",
    icao: airport.icao,
    stationName: airport.name,
    obsTime: new Date().toISOString(),
    rawMetar: raw,
    rawTaf: `TAF SIM ${airport.icao} — simulated outlook. Wind ${windDirDeg}° ${windSpeedKt}kt${windGustKt > windSpeedKt ? ` gusting ${windGustKt}kt` : ""}, visibility ${visKm.toFixed(1)} km, ${cloudCover} ${cloudBaseFt} ft, QNH ${Math.round(qnhHpa)} hPa.`,
    windDirDeg, windSpeedKt, windGustKt, windVariable: false,
    visibilityKm: visKm, clouds: [{ cover: cloudCover, baseFt: cloudBaseFt }], cloudCoverPct,
    cloudBaseFt, ceilingFt: cloudCoverPct >= 70 ? cloudBaseFt : null,
    tempC, dewC, qnhHpa,
    precip: phen.precip, precipType: phen.type, weatherLabel: phen.label,
    turbulence, flightCategory: flightCategory(cloudCoverPct >= 70 ? cloudBaseFt : 15000, visKm),
    altimeterInHg: Math.round(qnhHpa * 0.02953 * 100) / 100,
    fetchedAt: Date.now(),
  };
}

function readCache(icao) {
  try {
    const raw = localStorage.getItem(CACHE_PREFIX + icao);
    if (!raw) return null;
    const obj = JSON.parse(raw);
    if (!obj || Date.now() - obj.fetchedAt > CACHE_TTL) return null;
    return obj;
  } catch { return null; }
}
function writeCache(icao, data) {
  try { localStorage.setItem(CACHE_PREFIX + icao, JSON.stringify(data)); } catch { /* quota */ }
}

/**
 * Fetch live METAR + TAF. Never throws: returns cached live data or simulated weather.
 */
export async function fetchWeather(icao, { timeoutMs = 9000, force = false } = {}) {
  const code = String(icao || "").toUpperCase();
  if (!force) {
    const cached = readCache(code);
    if (cached) return { ...cached, cached: true };
  }
  try {
    const [mBody, tBody] = await Promise.all([
      fetchAwc(`${API}/metar?ids=${encodeURIComponent(code)}&format=json&taf=false&hours=2`, timeoutMs),
      fetchAwc(`${API}/taf?ids=${encodeURIComponent(code)}&format=json`, timeoutMs).catch(() => null),
    ]);
    const arr = JSON.parse(mBody);
    if (!Array.isArray(arr) || !arr.length) throw new Error("No METAR");
    let tafText = "";
    if (tBody) {
      try {
        const tafArr = JSON.parse(tBody);
        if (Array.isArray(tafArr) && tafArr.length) tafText = tafArr[0].rawTAF || "";
      } catch { /* optional */ }
    }
    const parsed = parseMetarJson(arr[0], tafText);
    parsed.icao = code;
    writeCache(code, parsed);
    return parsed;
  } catch (err) {
    const stale = (() => { try { return JSON.parse(localStorage.getItem(CACHE_PREFIX + code) || "null"); } catch { return null; } })();
    if (stale) return { ...stale, cached: true, stale: true };
    return syntheticWeather({ icao: code, name: code }, 0);
  }
}

/** UTC Date for the requested lighting preset at the airport's local solar time. */
export function timeForPreset(preset, lonDeg = 0, baseDate = new Date()) {
  if (!preset || preset === "live") return new Date();
  const hours = { dawn: 6.25, day: 13.0, dusk: 18.6, night: 23.2 }[preset] ?? 13.0;
  const utcHours = ((hours - lonDeg / 15) % 24 + 24) % 24;
  const d = new Date(Date.UTC(baseDate.getUTCFullYear(), baseDate.getUTCMonth(), baseDate.getUTCDate(), 0, 0, 0));
  d.setUTCSeconds(utcHours * 3600);
  return d;
}

/** Lighting phase at a given UTC date for an airport longitude. */
export function lightingPhase(date, lonDeg) {
  const utcH = date.getUTCHours() + date.getUTCMinutes() / 60;
  const solarH = ((utcH + lonDeg / 15) % 24 + 24) % 24;
  if (solarH < 5.2 || solarH > 20.6) return "night";
  if (solarH < 6.8) return "dawn";
  if (solarH > 18.5) return "dusk";
  return "day";
}

export function windComponents(windDirDeg, windSpeedKt, runwayHeadingDeg) {
  const d = ((windDirDeg - runwayHeadingDeg) * Math.PI) / 180;
  return { headwind: windSpeedKt * Math.cos(d), crosswind: windSpeedKt * Math.sin(d) };
}

export function formatWind(w) {
  if (!w) return "—";
  const dir = w.windVariable ? "VRB" : String(Math.round(w.windDirDeg / 10) * 10 % 360).padStart(3, "0");
  return `${dir}° ${Math.round(w.windSpeedKt)}kt${w.windGustKt > w.windSpeedKt ? ` G${Math.round(w.windGustKt)}` : ""}`;
}
