/**
 * Local state: settings, selection, flight logbook and custom liveries.
 * Data is kept in localStorage and mirrored to iOS UserDefaults through the bridge.
 */
import { readPersisted, writePersisted, Bridge } from "./native/Bridge.js";
import { airports, aircraftList, getAircraft, liveriesFor } from "./data/index.js";

const SETTINGS_KEY = "rmfs.settings.v1";
const LOGBOOK_KEY = "rmfs.logbook.v1";
const CUSTOM_KEY = "rmfs.customLiveries.v1";

export const DEFAULT_SETTINGS = {
  quality: "medium",
  controlMode: "buttons",           // buttons | joystick | tilt
  tiltSensitivity: 1.0,
  invertPitch: false,
  units: "aviation",                // aviation | metric
  timePreset: "live",               // live | dawn | day | dusk | night
  assists: { stability: true, autoTrim: true, autoSpoilers: true },
  showClouds: true,
  showTraffic: false,
  osmBuildings: true,
  mapStyle: "satellite",
  sound: true,
  volume: 0.65,
  speech: true,
  haptics: true,
  perfOverlay: false,               // FPS / frame-time overlay, off by default
  hudLayout: "full",                // full | compact
  allowTiltWhileChase: false,
  selection: { aircraftId: "a330-300", liveryId: "airfrance", origin: "LFPG", dest: "KJFK", paxPct: 80, cargoPct: 55, fuelPct: 45 },
};

function deepMerge(base, extra) {
  if (Array.isArray(base)) return Array.isArray(extra) ? extra : base;
  if (typeof base !== "object" || base === null) return extra === undefined ? base : extra;
  const out = { ...base };
  if (extra && typeof extra === "object") {
    for (const k of Object.keys(extra)) out[k] = k in base ? deepMerge(base[k], extra[k]) : extra[k];
  }
  return out;
}

function parseJson(raw, fallback) {
  if (!raw) return fallback;
  try { return JSON.parse(raw); } catch { return fallback; }
}

export function loadSettings() {
  const saved = parseJson(readPersisted(SETTINGS_KEY), {});
  const merged = deepMerge(DEFAULT_SETTINGS, saved || {});
  if (!["low", "medium", "high", "ultra"].includes(merged.quality)) merged.quality = "medium";
  // Validate selection references against bundled data.
  const sel = merged.selection;
  if (!aircraftList.some((a) => a.id === sel.aircraftId)) sel.aircraftId = "a330-300";
  const ac = getAircraft(sel.aircraftId);
  const custom = loadCustomLiveries();
  if (!liveriesFor(ac, custom).some((l) => l.id === sel.liveryId)) sel.liveryId = liveriesFor(ac, custom)[0]?.id || "blank";
  if (!airports.some((a) => a.icao === sel.origin)) sel.origin = "LFPG";
  if (!airports.some((a) => a.icao === sel.dest)) sel.dest = "KJFK";
  return merged;
}

export function saveSettings(settings) {
  writePersisted(SETTINGS_KEY, settings);
}

export function loadLogbook() {
  const arr = parseJson(readPersisted(LOGBOOK_KEY), []);
  return Array.isArray(arr) ? arr : [];
}
export function addLogbookEntry(entry) {
  const list = loadLogbook();
  list.unshift({ id: "f" + Date.now().toString(36), date: new Date().toISOString(), ...entry });
  const trimmed = list.slice(0, 120);
  writePersisted(LOGBOOK_KEY, trimmed);
  return trimmed;
}
export function clearLogbook() { writePersisted(LOGBOOK_KEY, []); }

export function loadCustomLiveries() {
  const arr = parseJson(readPersisted(CUSTOM_KEY), []);
  return Array.isArray(arr) ? arr.filter((c) => c && c.id && c.dataUrl) : [];
}
export function saveCustomLiveries(list) { writePersisted(CUSTOM_KEY, list); }
const MAX_CUSTOM_LIVERIES = 20;
// Custom liveries are mirrored into the native shell and injected at launch, so keep the total payload small.
const MAX_CUSTOM_LIVERY_CHARS = 2_000_000;

export function addCustomLivery({ name, dataUrl }) {
  const item = { id: "custom_" + Date.now().toString(36), name: String(name || "Custom Livery").slice(0, 40), dataUrl, createdAt: Date.now() };
  const candidate = [item, ...loadCustomLiveries()].slice(0, MAX_CUSTOM_LIVERIES);
  const kept = [];
  let total = 0;
  for (const c of candidate) {
    if (kept.length && total + c.dataUrl.length > MAX_CUSTOM_LIVERY_CHARS) continue;
    kept.push(c);
    total += c.dataUrl.length;
  }
  saveCustomLiveries(kept);
  return { id: item.id, name: item.name, dataUrl };
}
export function removeCustomLivery(id) {
  saveCustomLiveries(loadCustomLiveries().filter((c) => c.id !== id));
}

export function haptic(kind) {
  const s = state.settings;
  if (s && s.haptics === false) return;
  Bridge.haptic(kind);
}

/** Resize + compress an imported livery image so it fits in storage. */
export function processLiveryFile(file) {
  return new Promise((resolve, reject) => {
    if (!file) { reject(new Error("No file")); return; }
    if (!/^image\/(png|jpeg|jpg|webp)$/i.test(file.type)) { reject(new Error("Use a PNG, JPG or WebP image.")); return; }
    if (file.size > 12 * 1024 * 1024) { reject(new Error("Image is too large (max 12 MB).")); return; }
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const maxW = 1024, maxH = 512;
        const r = Math.min(maxW / img.width, maxH / img.height, 1);
        const c = document.createElement("canvas");
        c.width = Math.max(8, Math.round(img.width * r)); c.height = Math.max(8, Math.round(img.height * r));
        const g = c.getContext("2d");
        g.drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        let dataUrl = c.toDataURL("image/jpeg", 0.86);
        if (dataUrl.length > 900_000) dataUrl = c.toDataURL("image/jpeg", 0.65);
        resolve({ dataUrl, width: c.width, height: c.height });
      } catch (err) { URL.revokeObjectURL(url); reject(err); }
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("Could not read this image.")); };
    img.src = url;
  });
}

// Shared mutable app state (settings object is replaced on change).
export const state = {
  settings: null,
  customLiveries: [],
  flight: null,
  engine: null,
  screen: "menu",
};

export function ensureSettings() {
  state.customLiveries = loadCustomLiveries();
  state.settings = loadSettings();
  return state.settings;
}
