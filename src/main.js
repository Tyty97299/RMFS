import "./cesiumBase.js";
import "@fontsource-variable/inter/index.css";
import "@fontsource-variable/jetbrains-mono/index.css";
import "@fontsource/barlow-condensed/600.css";
import "@fontsource/barlow-condensed/700.css";
import "@fontsource/barlow-condensed/800.css";
import "@fontsource/barlow-condensed/900.css";
import "cesium/Build/Cesium/Widgets/widgets.css";
import "./styles.css";

import { GlobeEngine } from "./render/GlobeEngine.js";
import { HangarPreview } from "./render/HangarPreview.js";
import { InstrumentsDisplay } from "./render/Instruments.js";
import { AudioEngine } from "./audio/AudioEngine.js";
import { FlightController } from "./ui/flight.js";
import { createPlannerMap } from "./ui/plannerMap.js";
import { qs, qsa, toast, openModal, closeModal, currentModal, esc, icon, fmtDate } from "./ui/dom.js";
import {
  aircraftList, liveries, airports, getAircraft, getLivery, getAirport, liveriesFor, listRunwayEnds,
  pickPreferredRunway, searchAirports, FEATURED_ROUTES, distanceBetween, bearingBetween,
} from "./data/index.js";
import { fetchWeather, formatWind } from "./sim/Weather.js";
import { haversineNm, formatDuration, estimateFlightMinutes, clamp } from "./sim/geo.js";
import {
  state, ensureSettings, saveSettings, loadLogbook, addLogbookEntry, clearLogbook, loadCustomLiveries,
  addCustomLivery, removeCustomLivery, processLiveryFile, haptic, DEFAULT_SETTINGS,
} from "./store.js";
import { Bridge, writePersisted } from "./native/Bridge.js";

/* ------------------------------------------------------------------ */
/* Globals                                                             */
/* ------------------------------------------------------------------ */
let engine = null;
let audio = null;
let instruments = null;
let flight = null;
let plannerMap = null;
let hangarPreview = null;
let hangarPreviewTimer = null;
let lastFrame = performance.now();
let booted = false;

const app = {
  engine: null, audio: null, instruments: null,
  setLoading(on, text = "Loading…") {
    const el = qs("#loading-overlay");
    if (!el) return;
    el.classList.toggle("hidden", !on);
    if (on) qs("#loading-text").textContent = text;
  },
  exitFlight(target) { exitFlight(target); },
};

const planner = {
  built: false, depIcao: "LFPG", arrIcao: "KJFK",
  depRunway: null, arrRunway: null, depRunwayManual: false, arrRunwayManual: false,
  weatherDep: null, weatherArr: null, pickMode: "arr", fuelPct: 45, payloadPct: 70, weatherBusy: false,
};
const hangar = { built: false, family: "All", aircraftId: "a330-300", liveryId: "airfrance", liveryGroup: "all" };

const FEATURED_CODES = ["LFPG", "KJFK", "EGLL", "KLAX", "RJTT", "OMDB", "WSSS", "EHAM", "EDDF", "LSZH", "VHHH", "YSSY", "LEMD", "KORD"];
const featuredAirports = FEATURED_CODES.map((c) => getAirport(c)).filter(Boolean);
const rwyKey = (spec) => (spec ? `${spec.runwayId}:${spec.end}` : "");
const specFromKey = (airport, key) => {
  const [runwayId, end] = String(key).split(":");
  const ends = listRunwayEnds(airport);
  const e = ends.find((x) => String(x.runwayId) === runwayId && x.end === end);
  return e ? { runwayId: e.runwayId, end: e.end, ident: e.ident } : null;
};
const preferredSpec = (airport, wx) => {
  const p = pickPreferredRunway(airport, wx?.windDirDeg || 0, wx?.windSpeedKt || 0);
  return p ? { runwayId: p.runwayId, end: p.end, ident: p.ident } : null;
};
const selectedAircraft = () => getAircraft(state.settings.selection.aircraftId);
function resolveLivery(ac, id = state.settings.selection.liveryId) {
  const list = liveriesFor(ac, state.customLiveries);
  return list.find((l) => l.id === id) || list[0] || getLivery("blank");
}
function loadFromSelection(ac) {
  const s = state.settings.selection;
  let fuel = Math.round(ac.fuelCapacityKg * clamp((s.fuelPct ?? 45) / 100, 0.05, 1));
  const maxFuel = Math.max(ac.fuelCapacityKg * 0.05, ac.mtowKg - ac.oewKg);
  fuel = Math.min(fuel, maxFuel);
  let payload = Math.round(ac.maxPayloadKg * clamp((s.payloadPct ?? 70) / 100, 0, 1));
  payload = Math.min(payload, Math.max(0, ac.mtowKg - ac.oewKg - fuel), ac.maxPayloadKg);
  return { fuelKg: fuel, payloadKg: payload };
}

/* ------------------------------------------------------------------ */
/* Boot                                                                */
/* ------------------------------------------------------------------ */
async function init() {
  ensureSettings();
  bootText("Connecting to real-world imagery and terrain…");
  engine = new GlobeEngine(qs("#cesium-container"), {
    quality: state.settings.quality,
    onEvent: (ev) => {
      if (ev.type === "status") { bootText(ev.message); toast(ev.message, "info", 3200); }
      if (ev.type === "osm" && ev.count > 0) toast(`OpenStreetMap: ${ev.count} real structures added`, "ok", 2000);
      if (ev.type === "traffic" && state.screen === "flight") { /* HUD chip reads engine state */ }
    },
  });
  try {
    await engine.init();
  } catch (err) {
    console.error("Engine init failed", err);
    bootFail("Could not start the 3D globe. " + (err?.message || "WebGL is required."));
    return;
  }
  app.engine = engine;
  engine.setMapStyle(state.settings.mapStyle);
  engine.setOsmEnrichment(state.settings.osmBuildings);
  engine.setMenuMode(true, featuredAirports);

  audio = new AudioEngine(); app.audio = audio;
  audio.setEnabled(state.settings.sound); audio.setVolume(state.settings.volume);
  instruments = new InstrumentsDisplay({
    pfd: qs("#pfd-canvas"), nd: qs("#nd-canvas"), ecam: qs("#ecam-canvas"),
    onError: (key) => toast(`Display ${key.toUpperCase()} draw error — see console`, "warn"),
  });
  app.instruments = instruments;
  flight = new FlightController(app);

  renderMenu();
  bindGlobal();
  setScreen("menu");
  booted = true;
  hideBoot();
  lastFrame = performance.now();
  requestAnimationFrame(loop);
  // Read-only diagnostic handle for the browser console and automated checks.
  window.__RMFS_DEBUG__ = { get flight() { return flight; }, get engine() { return engine; }, get planner() { return planner; } };
  installCaptureHook();
  window.__RMFS_READY__ = true;
  // Warm the menu weather widget.
  refreshMenuWeather();
}

function bootText(t) { const el = qs("#boot-text"); if (el) el.textContent = t; }
function hideBoot() {
  const b = qs("#boot-loader");
  if (!b) return;
  b.classList.add("done");
  setTimeout(() => b.remove(), 650);
}
function bootFail(message) {
  const el = qs("#boot-loader");
  if (!el) return;
  el.classList.remove("done");
  qs("#boot-text").textContent = message;
  const bar = qs(".boot-bar"); if (bar) bar.style.display = "none";
  const btn = document.createElement("button");
  btn.className = "btn primary"; btn.textContent = "Retry";
  btn.addEventListener("click", () => location.reload());
  el.querySelector(".boot-inner")?.appendChild(btn);
}

function loop(ts) {
  requestAnimationFrame(loop);
  const dt = Math.min(0.1, Math.max(0.001, (ts - lastFrame) / 1000));
  lastFrame = ts;
  if (booted && state.screen === "flight") {
    try { flight.tick(dt); } catch (err) { console.error("Flight loop error", err); }
  }
}

function bindGlobal() {
  // Audio must be unlocked by the first user gesture on iOS.
  const unlock = () => { audio.start(); audio.resume(); };
  window.addEventListener("pointerdown", unlock, { once: true, capture: true });
  window.addEventListener("keydown", unlock, { once: true, capture: true });
  window.addEventListener("resize", () => {
    engine?.resize();
    instruments?.resize();
    if (state.screen === "planner" && plannerMap) plannerMap.render({ dep: getAirport(planner.depIcao), arr: getAirport(planner.arrIcao), onPickMode: planner.pickMode });
  });
  window.addEventListener("orientationchange", () => setTimeout(() => { engine?.resize(); instruments?.resize(); }, 250));
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) { if (state.screen === "flight" && flight?.active && !flight.paused) { audio.setActive(false); } }
    else if (state.screen === "flight" && flight?.active && !flight.paused) { audio.setActive(true); audio.resume(); }
    lastFrame = performance.now();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && currentModal()) {
      const box = currentModal().el;
      const x = box.querySelector("#pause-x, .modal-close");
      if (x) { e.preventDefault(); x.click(); }
    }
  });
}

/* ------------------------------------------------------------------ */
/* Screen switching                                                    */
/* ------------------------------------------------------------------ */
function setScreen(name) {
  state.screen = name;
  document.body.dataset.screen = name;
  for (const s of ["menu", "planner", "hangar", "settings", "logbook", "flight"]) {
    qs("#screen-" + s)?.classList.toggle("active", s === name);
  }
  if (name !== "hangar") destroyHangar();
  if (name === "menu") { engine?.setMenuMode(true, featuredAirports); refreshMenuWeather(); const m = qs("#screen-menu"); if (m) renderMenu(); }
  if (name === "logbook") renderLogbook();
  if (name === "settings") renderSettings();
  if (name === "hangar") openHangar();
  if (name === "planner") openPlanner();
  if (name === "flight") {
    const m = qs("#mcp-panel"); // resize instruments after layout settles
    requestAnimationFrame(() => instruments?.resize());
    void m;
  }
  haptic("light");
}

async function exitFlight(target = "menu") {
  try { flight?.stop(); } catch (err) { console.warn(err); }
  engine?.setMenuMode(true, featuredAirports);
  engine?.setTrafficEnabled(false);
  engine?.clearTrails();
  engine?.setWeatherClouds?.(null);
  engine?.clearCaptureCamera?.();
  audio?.setActive(false);
  Bridge.setOrientation("portrait");
  Bridge.setKeepAwake(false);
  haptic("light");
  if (target === "logbook") { setScreen("logbook"); } else { setScreen("menu"); }
}

/* ------------------------------------------------------------------ */
/* Main menu                                                           */
/* ------------------------------------------------------------------ */
function renderMenu() {
  const root = qs("#screen-menu");
  if (!root || !state.settings) return;
  const sel = state.settings.selection;
  const ac = selectedAircraft();
  const liv = resolveLivery(ac);
  const dep = getAirport(sel.origin) || getAirport("LFPG");
  const arr = getAirport(sel.dest) || getAirport("KJFK");
  const nm = Math.round(haversineNm(dep.lat, dep.lon, arr.lat, arr.lon));
  const col = liv.colors || {};
  root.innerHTML = `
    <div class="menu-shade"></div>
    <div class="menu-inner">
      <header class="menu-top">
        <div class="brand">
          <div class="brand-mark"><svg viewBox="0 0 64 64" aria-hidden="true"><path d="M10 36 54 14 39 52 30 38 18 43l6-11z" fill="currentColor"/></svg></div>
          <div><div class="brand-name">RMFS</div><div class="brand-sub">REAL MOBILE FLIGHT SIMULATOR</div></div>
        </div>
        <nav class="menu-topnav" aria-label="Menu">
          <button class="link-btn" data-nav="logbook">${icon("book")} Logbook</button>
          <button class="link-btn" data-nav="settings">${icon("gear")} Settings</button>
          <button class="link-btn" data-nav="about">About</button>
        </nav>
      </header>
      <main class="menu-main">
        <section class="hero">
          <div class="hero-eyebrow"><span class="dot"></span> OPEN SOURCE · MIT LICENSE · KEYLESS REAL-WORLD DATA</div>
          <h1>The world is<br><span class="grad">your runway.</span></h1>
          <p class="hero-copy">A full flight simulator built on real terrain, real airports and live weather. Pick an Airbus A330 or Boeing 737, choose a livery, and fly anywhere on Earth — from your iPhone.</p>
          <div class="hero-cta">
            <button class="btn primary xl" id="menu-fly">${icon("play")} Fly Now <small>${esc(dep.icao)} → ${esc(arr.icao)}</small></button>
            <button class="btn xl" id="menu-plan">${icon("map")} Flight Planner</button>
            <button class="btn xl ghost" id="menu-hangar">${icon("hangar")} Hangar</button>
          </div>
          <div class="quick-routes">
            <span class="qr-label">QUICK ROUTES</span>
            <div class="chips">
              ${FEATURED_ROUTES.map((r) => `<button class="chip-btn" data-quick-dep="${r.dep}" data-quick-arr="${r.arr}">${esc(r.label)}<small>${esc(r.sub)}</small></button>`).join("")}
            </div>
          </div>
          <div class="hero-facts">
            <div><b>${airports.length}</b><span>real airports (OurAirports)</span></div>
            <div><b>${aircraftList.length}</b><span>variants · A330 &amp; 737 families</span></div>
            <div><b>${liveries.length}</b><span>liveries + custom PNG import</span></div>
            <div><b>LIVE</b><span>METAR / TAF from NOAA</span></div>
          </div>
        </section>
        <aside class="menu-side">
          <button class="selection-card" id="menu-selection" aria-label="Edit route and aircraft">
            <div class="sel-head"><span>NEXT FLIGHT</span><span class="sel-dot" style="background:linear-gradient(135deg, ${esc(col.base || "#fff")} 0 55%, ${esc(col.tail || "#38f")} 55% 100%)"></span></div>
            <div class="sel-route"><b>${esc(dep.icao)}</b><i></i><span class="sel-plane">✈</span><i></i><b>${esc(arr.icao)}</b></div>
            <div class="sel-cities">${esc(dep.city || dep.name)} → ${esc(arr.city || arr.name)} <span>· ${nm.toLocaleString("en-US")} NM</span></div>
            <div class="sel-ac"><span>${esc(ac.name)}</span><em>${esc(liv.name)}</em></div>
            <div class="sel-wx" id="menu-wx"><span class="skeleton-dot"></span> Loading live weather…</div>
          </button>
          <button class="btn wide" id="menu-final">Fly final approach into ${esc(arr.icao)} →</button>
          <button class="btn wide subtle" id="menu-gate">Start at the gate · ${esc(dep.icao)}</button>
          <div class="menu-credit">
            <span class="pulse-dot"></span> Real-world data streamed live: Esri World Imagery &amp; Terrain, OpenStreetMap, OurAirports, NOAA Aviation Weather Center${state.settings.showTraffic ? ", OpenSky Network" : ""}.
          </div>
        </aside>
      </main>
      <footer class="menu-foot">
        <span>RMFS v1.0 · Open source under MIT</span>
        <span>Not for real-world navigation or flight training.</span>
      </footer>
      <nav class="dock" aria-label="Quick navigation">
        <button class="dock-item active" data-nav="menu">${icon("play")}<span>Fly</span></button>
        <button class="dock-item" data-nav="planner">${icon("map")}<span>Planner</span></button>
        <button class="dock-item" data-nav="hangar">${icon("plane")}<span>Hangar</span></button>
        <button class="dock-item" data-nav="logbook">${icon("book")}<span>Logbook</span></button>
        <button class="dock-item" data-nav="settings">${icon("gear")}<span>Settings</span></button>
      </nav>
    </div>`;

  const selRec = { depCode: dep.icao, arrCode: arr.icao, load: loadFromSelection(ac), initialCamera: "chase" };
  qs("#menu-fly", root).addEventListener("click", () => { haptic("medium"); launchFlight({ ...selRec, mode: "runway" }); });
  qs("#menu-final", root).addEventListener("click", () => { haptic("medium"); launchFlight({ ...selRec, mode: "final10" }); });
  qs("#menu-gate", root).addEventListener("click", () => { haptic("medium"); launchFlight({ ...selRec, mode: "gate" }); });
  qs("#menu-plan", root).addEventListener("click", () => setScreen("planner"));
  qs("#menu-hangar", root).addEventListener("click", () => setScreen("hangar"));
  qs("#menu-selection", root).addEventListener("click", () => setScreen("planner"));
  qsa("[data-quick-dep]", root).forEach((b) => b.addEventListener("click", () => {
    state.settings.selection.origin = b.dataset.quickDep;
    state.settings.selection.dest = b.dataset.quickArr;
    saveSettings(state.settings);
    setScreen("planner");
  }));
  qsa("[data-nav]", document).forEach((b) => {
    if (b.closest("#screen-menu") !== root && b.closest("nav.dock") == null && b.closest(".menu-topnav") == null) return;
    b.addEventListener("click", () => {
      const t = b.dataset.nav;
      if (t === "about") { showAbout(); return; }
      if (t === "menu") { setScreen("menu"); return; }
      setScreen(t);
    });
  });
}

async function refreshMenuWeather() {
  const el = qs("#menu-wx");
  if (!el) return;
  const sel = state.settings.selection;
  const dep = getAirport(sel.origin) || getAirport("LFPG");
  try {
    const wx = await fetchWeather(dep.icao);
    const el2 = qs("#menu-wx");
    if (!el2) return;
    const live = wx.source === "LIVE METAR";
    el2.innerHTML = `<span class="badge ${live ? "live" : "sim"}">${live ? (wx.cached ? "LIVE METAR · CACHED" : "LIVE METAR") : "SIMULATED WX"}</span> ${esc(dep.icao)} · ${esc(formatWind(wx))} · ${esc(wx.weatherLabel || "Dry")} · ${Math.round(wx.tempC)}°C · Q${Math.round(wx.qnhHpa)}`;
  } catch {
    const el2 = qs("#menu-wx");
    if (el2) el2.textContent = "Weather unavailable — simulated conditions will be used.";
  }
}

/* ------------------------------------------------------------------ */
/* Flight launch                                                       */
/* ------------------------------------------------------------------ */
async function launchFlight({ mode = "runway", depCode, arrCode, depRunwaySpec = null, arrRunwaySpec = null, weatherDep = null, weatherArr = null, load = null, initialCamera = "chase", timeDate = null }) {
  const dep = getAirport(depCode) || getAirport(state.settings.selection.origin) || getAirport("LFPG");
  const arr = getAirport(arrCode) || getAirport(state.settings.selection.dest) || getAirport("KJFK");
  if (!dep || !arr) { toast("Select valid departure and arrival airports", "warn"); return; }
  const ac = selectedAircraft();
  const liv = resolveLivery(ac);
  state.settings.selection.origin = dep.icao; state.settings.selection.dest = arr.icao;
  saveSettings(state.settings);
  destroyHangar();
  closeModal(true);
  setScreen("flight");
  audio.start(); audio.setEnabled(state.settings.sound); audio.setVolume(state.settings.volume);
  if (state.settings.sound) audio.resume();
  Bridge.setOrientation("landscape");
  Bridge.setKeepAwake(true);
  Bridge.setStatusBarDark(true);
  const routeNm = dep.icao === arr.icao ? 0 : haversineNm(dep.lat, dep.lon, arr.lat, arr.lon);
  await flight.start({
    dep, arr, aircraft: ac, livery: liv, mode, depRunwaySpec, arrRunwaySpec, weatherDep, weatherArr,
    routeNm, load: load || loadFromSelection(ac), initialCamera, timeDate,
  });
}

/* ------------------------------------------------------------------ */
/* Flight planner                                                      */
/* ------------------------------------------------------------------ */
function openPlanner() {
  const sel = state.settings.selection;
  planner.depIcao = sel.origin; planner.arrIcao = sel.dest;
  planner.fuelPct = sel.fuelPct ?? 45; planner.payloadPct = sel.payloadPct ?? 70;
  planner.depRunwayManual = false; planner.arrRunwayManual = false;
  planner.depRunway = null; planner.arrRunway = null;
  if (!planner.built) buildPlannerSkeleton();
  const depChanged = planner._lastDep !== planner.depIcao || !planner.weatherDep;
  const arrChanged = planner._lastArr !== planner.arrIcao || !planner.weatherArr;
  if (depChanged || arrChanged) {
    if (!planner.weatherDep || planner._lastDep !== planner.depIcao) planner.weatherDep = null;
    if (!planner.weatherArr || planner._lastArr !== planner.arrIcao) planner.weatherArr = null;
    planner._lastDep = planner.depIcao; planner._lastArr = planner.arrIcao;
    refreshPlannerWeather(false);
  } else {
    autoPickRunways();
  }
  renderPlanner();
}

function buildPlannerSkeleton() {
  planner.built = true;
  const root = qs("#screen-planner");
  root.innerHTML = `
    <div class="subpage planner-page">
      <header class="sub-top">
        <button class="icon-btn" data-back="menu" aria-label="Back to menu">${icon("back")}</button>
        <div class="sub-title"><div class="sub-kicker">FLIGHT PLANNER</div><h1>Build your flight</h1></div>
        <div class="sub-actions">
          <button class="btn small" id="pl-refresh">Refresh live weather</button>
          <button class="btn small primary" id="pl-start-top">Start flight</button>
        </div>
      </header>
      <div class="planner-layout">
        <div class="planner-form">
          <section class="card">
            <div class="card-head"><h3>Route</h3><button class="link-btn" id="pl-swap">⇄ Swap</button></div>
            <div class="ap-row">
              <label class="ap-field"><span class="ap-tag dep">DEPARTURE</span><input id="pl-dep-search" type="text" autocomplete="off" spellcheck="false" placeholder="City, ICAO or IATA"><div class="search-results" id="pl-dep-results"></div></label>
              <label class="ap-field"><span class="ap-tag arr">ARRIVAL</span><input id="pl-arr-search" type="text" autocomplete="off" spellcheck="false" placeholder="City, ICAO or IATA"><div class="search-results" id="pl-arr-results"></div></label>
            </div>
            <div class="rwy-row">
              <label class="field"><span>Departure runway</span><select id="pl-dep-rwy"></select></label>
              <label class="field"><span>Arrival runway</span><select id="pl-arr-rwy"></select></label>
            </div>
            <p class="hint">Runways are ranked against the live wind. Pick another end any time.</p>
          </section>

          <section class="card">
            <div class="card-head"><h3>Live weather</h3><span class="hint" id="pl-wx-updated"></span></div>
            <div class="wx-cards">
              <div class="wx-card" id="pl-wx-dep"></div>
              <div class="wx-card" id="pl-wx-arr"></div>
            </div>
          </section>

          <section class="card">
            <div class="card-head"><h3>Fuel &amp; payload</h3><span class="hint" id="pl-load-summary"></span></div>
            <label class="slider-row"><span>Fuel <b id="pl-fuel-val">45%</b></span><input id="pl-fuel" type="range" min="5" max="100" step="1" value="45"></label>
            <label class="slider-row"><span>Payload <b id="pl-payload-val">70%</b></span><input id="pl-payload" type="range" min="0" max="100" step="1" value="70"></label>
            <p class="hint">Fuel and payload change takeoff distance, climb rate and landing speed.</p>
          </section>

          <section class="card pl-actions-card">
            <h3>Ready to fly?</h3>
            <div class="pl-actions">
              <button class="btn primary" id="pl-start">${icon("play")} Start flight <small>takeoff runway</small></button>
              <button class="btn" id="pl-final">${icon("plane")} Final approach <small>10 NM · autoland</small></button>
              <button class="btn" id="pl-gate">${icon("hangar")} At gate <small>cold &amp; dark start</small></button>
            </div>
            <p class="hint" id="pl-status"></p>
          </section>
        </div>

        <div class="planner-visual">
          <section class="card map-card">
            <div class="map-toolbar">
              <div><h3>Route map</h3><span class="hint">Real Natural Earth outlines · great-circle route</span></div>
              <div class="seg small" role="group" aria-label="Map click action">
                <button data-pick="dep" id="pl-pick-dep">Set departure</button>
                <button data-pick="arr" id="pl-pick-arr" class="active">Set arrival</button>
              </div>
            </div>
            <div class="map-wrap"><svg id="pl-map" role="img" aria-label="World route map"></svg>
              <div class="map-legend"><span><i class="lg dep"></i>Departure</span><span><i class="lg arr"></i>Arrival</span><span><i class="lg sid"></i>SID</span><span><i class="lg star"></i>STAR</span></div>
            </div>
          </section>
          <section class="card summary-card" id="pl-summary"></section>
        </div>
      </div>
    </div>`;

  plannerMap = createPlannerMap(qs("#pl-map"), {
    onPick: (a) => {
      if (!a) return;
      haptic("light");
      setPlannerAirport(planner.pickMode, a.icao);
    },
  });

  qs("[data-back]", root).addEventListener("click", () => setScreen("menu"));
  qs("#pl-refresh", root).addEventListener("click", () => refreshPlannerWeather(true));
  qs("#pl-swap", root).addEventListener("click", () => {
    const d = planner.depIcao; planner.depIcao = planner.arrIcao; planner.arrIcao = d;
    const wd = planner.weatherDep; planner.weatherDep = planner.weatherArr; planner.weatherArr = wd;
    planner.depRunway = null; planner.arrRunway = null; planner.depRunwayManual = false; planner.arrRunwayManual = false;
    syncPlannerSelection(); autoPickRunways(); renderPlanner(); haptic("light");
    if (!planner.weatherDep) refreshPlannerWeather(false);
  });
  bindAirportSearch("dep"); bindAirportSearch("arr");
  qs("#pl-dep-rwy", root).addEventListener("change", (e) => { planner.depRunway = specFromKey(getAirport(planner.depIcao), e.target.value); planner.depRunwayManual = true; renderPlanner(); });
  qs("#pl-arr-rwy", root).addEventListener("change", (e) => { planner.arrRunway = specFromKey(getAirport(planner.arrIcao), e.target.value); planner.arrRunwayManual = true; renderPlanner(); });
  qs("#pl-fuel", root).addEventListener("input", (e) => { planner.fuelPct = Number(e.target.value); syncPlannerSelection(); renderPlannerLoad(); });
  qs("#pl-payload", root).addEventListener("input", (e) => { planner.payloadPct = Number(e.target.value); syncPlannerSelection(); renderPlannerLoad(); });
  qsa("[data-pick]", root).forEach((b) => b.addEventListener("click", () => {
    planner.pickMode = b.dataset.pick;
    qsa("[data-pick]", root).forEach((x) => x.classList.toggle("active", x === b));
    haptic("light");
  }));
  for (const id of ["#pl-start", "#pl-start-top"]) qs(id, root).addEventListener("click", () => startFromPlanner("runway"));
  qs("#pl-final", root).addEventListener("click", () => startFromPlanner("final10"));
  qs("#pl-gate", root).addEventListener("click", () => startFromPlanner("gate"));
}

function bindAirportSearch(role) {
  const input = qs(`#pl-${role}-search`), results = qs(`#pl-${role}-results`);
  const show = () => {
    const list = searchAirports(input.value === displayAirportName(role) ? "" : input.value, 8);
    results.innerHTML = list.map((a) => `<button class="sr-item" data-icao="${esc(a.icao)}"><b>${esc(a.icao)}</b><span>${a.iata ? esc(a.iata) + " · " : ""}${esc(a.city || "")} — ${esc(a.name)}</span></button>`).join("");
    results.classList.add("open");
    qsa(".sr-item", results).forEach((b) => b.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      results.classList.remove("open");
      setPlannerAirport(role, b.dataset.icao);
    }));
  };
  input.addEventListener("focus", () => { input.select(); show(); });
  input.addEventListener("input", show);
  input.addEventListener("blur", () => setTimeout(() => results.classList.remove("open"), 160));
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      const first = qs(".sr-item", results);
      if (first) { results.classList.remove("open"); setPlannerAirport(role, first.dataset.icao); input.blur(); }
    }
  });
}
function displayAirportName(role) {
  const a = getAirport(role === "dep" ? planner.depIcao : planner.arrIcao);
  return a ? `${a.icao} · ${a.city || a.name}` : "";
}
function setPlannerAirport(role, icao) {
  const a = getAirport(icao);
  if (!a) return;
  if (role === "dep") {
    planner.depIcao = a.icao; planner.depRunway = null; planner.depRunwayManual = false; planner.weatherDep = null;
  } else {
    planner.arrIcao = a.icao; planner.arrRunway = null; planner.arrRunwayManual = false; planner.weatherArr = null;
  }
  syncPlannerSelection();
  renderPlanner();
  fetchWeather(a.icao).then((wx) => {
    if (role === "dep" && planner.depIcao === a.icao) planner.weatherDep = wx;
    if (role === "arr" && planner.arrIcao === a.icao) planner.weatherArr = wx;
    planner._lastDep = planner.depIcao; planner._lastArr = planner.arrIcao;
    autoPickRunways(); renderPlanner();
  });
  haptic("light");
}

function syncPlannerSelection() {
  state.settings.selection.origin = planner.depIcao;
  state.settings.selection.dest = planner.arrIcao;
  state.settings.selection.fuelPct = planner.fuelPct;
  state.settings.selection.payloadPct = planner.payloadPct;
  saveSettings(state.settings);
}
function autoPickRunways() {
  const dep = getAirport(planner.depIcao), arr = getAirport(planner.arrIcao);
  if (!dep || !arr) return;
  if (!planner.depRunwayManual || !planner.depRunway) planner.depRunway = preferredSpec(dep, planner.weatherDep) || planner.depRunway;
  if (!planner.arrRunwayManual || !planner.arrRunway) planner.arrRunway = preferredSpec(arr, planner.weatherArr) || planner.arrRunway;
}
async function refreshPlannerWeather(force) {
  if (planner.weatherBusy) return;
  planner.weatherBusy = true;
  const dep = getAirport(planner.depIcao), arr = getAirport(planner.arrIcao);
  if (!dep || !arr) { planner.weatherBusy = false; return; }
  const btn = qs("#pl-refresh"); if (btn) { btn.disabled = true; btn.textContent = "Fetching METAR / TAF…"; }
  try {
    const [wd, wa] = await Promise.all([
      dep.icao === arr.icao ? null : fetchWeather(dep.icao, { force: !!force }),
      dep.icao === arr.icao ? null : fetchWeather(arr.icao, { force: !!force }),
    ]);
    const shared = wd || await fetchWeather(dep.icao, { force: !!force });
    planner.weatherDep = dep.icao === arr.icao ? shared : wd;
    planner.weatherArr = dep.icao === arr.icao ? shared : wa;
    planner.weatherUpdated = Date.now();
    planner._lastDep = planner.depIcao; planner._lastArr = planner.arrIcao;
    autoPickRunways();
  } catch (err) {
    toast("Weather refresh failed — using whatever is available", "warn");
  } finally {
    planner.weatherBusy = false;
    if (btn) { btn.disabled = false; btn.textContent = "Refresh live weather"; }
    renderPlanner();
  }
}

function wxCardHtml(a, wx, role) {
  if (!a) return "";
  const head = `<div class="wx-card-head"><div><b>${esc(a.icao)}</b><span>${esc(a.city || a.name)}</span></div><span class="wx-role ${role}">${role === "dep" ? "DEP" : "ARR"}</span></div>`;
  if (!wx) return `${head}<div class="wx-loading"><span class="skeleton-dot"></span> Fetching live METAR${role === "arr" ? " / TAF" : ""}…</div>`;
  const live = wx.source === "LIVE METAR";
  const clouds = (wx.clouds || []).length ? wx.clouds.slice(0, 3).map((c) => `${c.cover}${c.baseFt ? " " + c.baseFt + "ft" : ""}`).join(", ") : "Clear skies";
  return `${head}
    <div class="wx-badges"><span class="badge ${live ? "live" : "sim"}">${live ? (wx.stale ? "LIVE METAR · CACHED" : "LIVE METAR") : "SIMULATED"}</span><span class="badge cat cat-${esc(wx.flightCategory || "VFR")}">${esc(wx.flightCategory || "VFR")}</span></div>
    <div class="wx-grid">
      <div><span>Wind</span><b>${esc(formatWind(wx))}</b></div>
      <div><span>Visibility</span><b>${Number(wx.visibilityKm || 10).toFixed(1)} km</b></div>
      <div><span>Clouds</span><b>${esc(clouds)}</b></div>
      <div><span>Temp / Dew</span><b>${Math.round(wx.tempC)}°C / ${Math.round(wx.dewC)}°C</b></div>
      <div><span>QNH</span><b>${Math.round(wx.qnhHpa)} hPa</b></div>
      <div><span>Conditions</span><b>${esc(wx.weatherLabel || "Dry")}</b></div>
    </div>
    <p class="metar-raw">${esc(wx.rawMetar || "")}</p>
    ${wx.rawTaf ? `<details class="taf"><summary>TAF outlook</summary><p class="metar-raw">${esc(wx.rawTaf)}</p></details>` : ""}`;
}

function runwayOptionsHtml(airport, spec) {
  const ends = listRunwayEnds(airport);
  return ends.map((e) => {
    const key = `${e.runwayId}:${e.end}`;
    const sel = spec && String(spec.runwayId) === String(e.runwayId) && spec.end === e.end ? "selected" : "";
    return `<option value="${esc(key)}" ${sel}>RWY ${esc(e.ident)} · ${Math.round(e.lengthFt).toLocaleString("en-US")} ft · ${esc(e.surface || "")} · ${Math.round(e.heading)}°</option>`;
  }).join("");
}

function renderPlannerLoad() {
  const ac = selectedAircraft();
  const arr = getAirport(planner.arrIcao) || getAirport("KJFK");
  const load = loadFromSelection(ac);
  const gw = ac.oewKg + load.payloadKg + load.fuelKg;
  const fv = qs("#pl-fuel-val"), pv = qs("#pl-payload-val"), sum = qs("#pl-load-summary");
  if (fv) fv.textContent = `${planner.fuelPct}% · ${(load.fuelKg / 1000).toFixed(1)} t`;
  if (pv) pv.textContent = `${planner.payloadPct}% · ${(load.payloadKg / 1000).toFixed(1)} t`;
  if (sum) sum.innerHTML = `GW ${(gw / 1000).toFixed(1)} t / MTOW ${(ac.mtowKg / 1000).toFixed(0)} t · ${gw > ac.mtowKg ? '<span class="warn-txt">over limit — payload trimmed on load</span>' : '<span class="ok-txt">within limits</span>'}`;
  void arr;
}

function renderPlanner() {
  if (!planner.built) return;
  const root = qs("#screen-planner");
  const dep = getAirport(planner.depIcao) || getAirport("LFPG");
  const arr = getAirport(planner.arrIcao) || getAirport("KJFK");
  // Inputs
  for (const role of ["dep", "arr"]) {
    const inp = qs(`#pl-${role}-search`, root);
    if (inp && document.activeElement !== inp) inp.value = displayAirportName(role);
  }
  // Runway selects
  const depSel = qs("#pl-dep-rwy", root), arrSel = qs("#pl-arr-rwy", root);
  depSel.innerHTML = runwayOptionsHtml(dep, planner.depRunway);
  arrSel.innerHTML = runwayOptionsHtml(arr, planner.arrRunway);
  if (planner.depRunway) depSel.value = rwyKey(planner.depRunway);
  if (planner.arrRunway) arrSel.value = rwyKey(planner.arrRunway);
  // Weather
  qs("#pl-wx-dep", root).innerHTML = wxCardHtml(dep, planner.weatherDep, "dep");
  qs("#pl-wx-arr", root).innerHTML = dep.icao === arr.icao && planner.weatherDep ? wxCardHtml(arr, planner.weatherDep, "arr") : wxCardHtml(arr, planner.weatherArr, "arr");
  const upd = qs("#pl-wx-updated", root);
  if (upd) upd.textContent = planner.weatherBusy ? "Fetching…" : planner.weatherUpdated ? `Updated ${new Date(planner.weatherUpdated).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : "";
  // Sliders
  qs("#pl-fuel", root).value = planner.fuelPct;
  qs("#pl-payload", root).value = planner.payloadPct;
  renderPlannerLoad();
  // Summary
  const ac = selectedAircraft();
  const liv = resolveLivery(ac);
  const nm = haversineNm(dep.lat, dep.lon, arr.lat, arr.lon);
  const brg = bearingBetween(dep, arr);
  const cruiseKt = ac.cruiseKt || 460;
  const estMin = dep.icao === arr.icao ? 20 : estimateFlightMinutes(nm, cruiseKt);
  const block = nm / cruiseKt + 0.35;
  const burnKgH = ac.family === "A330" ? 5600 : 2500;
  const tripFuel = Math.round(block * burnKgH + 1600);
  const eta = new Date(Date.now() + estMin * 60000);
  const load = loadFromSelection(ac);
  const etaStr = eta.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  qs("#pl-summary", root).innerHTML = `
    <h3>Flight summary</h3>
    <div class="sum-route"><b>${esc(dep.icao)}</b><span>→</span><b>${esc(arr.icao)}</b></div>
    <div class="sum-cities">${esc(dep.city || dep.name)} → ${esc(arr.city || arr.name)}</div>
    <div class="sum-grid">
      <div><span>Distance</span><b>${Math.round(nm).toLocaleString("en-US")} NM</b><small>${Math.round(nm * 1.852).toLocaleString("en-US")} km</small></div>
      <div><span>Initial bearing</span><b>${String(Math.round(brg)).padStart(3, "0")}°</b><small>great circle</small></div>
      <div><span>Est. flight time</span><b>${formatDuration(estMin)}</b><small>live ETA ${etaStr}</small></div>
      <div><span>Trip fuel (est.)</span><b>${(tripFuel / 1000).toFixed(1)} t</b><small>~${Math.round(tripFuel / (load.fuelKg || 1) * 100)}% of loaded fuel</small></div>
      <div><span>Aircraft</span><b>${esc(ac.name)}</b><small>${esc(liv.name)} · ${esc(ac.engines.model)}</small></div>
      <div><span>Cruise</span><b>M ${ac.cruiseMach.toFixed(2)} · ${ac.cruiseKt} kt</b><small>ceiling ${ac.ceilingFt.toLocaleString("en-US")} ft</small></div>
    </div>
    <p class="hint">SID / STAR shown as 32–36 NM previews. The aircraft follows the great-circle route with LNAV.</p>`;
  // Map
  plannerMap?.render({ dep, arr, onPickMode: planner.pickMode });
  const st = qs("#pl-status", root);
  if (st) st.textContent = planner.weatherBusy ? "Fetching live weather…" : `${dep.icao} ${planner.depRunway ? "RWY " + planner.depRunway.ident : ""} → ${arr.icao} ${planner.arrRunway ? "RWY " + planner.arrRunway.ident : ""}`;
}

function startFromPlanner(mode) {
  const dep = getAirport(planner.depIcao), arr = getAirport(planner.arrIcao);
  if (!dep || !arr) { toast("Choose a departure and arrival airport first", "warn"); return; }
  syncPlannerSelection();
  const ac = selectedAircraft();
  const load = loadFromSelection(ac);
  haptic("medium");
  launchFlight({
    mode, depCode: dep.icao, arrCode: arr.icao,
    depRunwaySpec: planner.depRunway, arrRunwaySpec: planner.arrRunway,
    weatherDep: planner.weatherDep, weatherArr: planner.weatherArr, load, initialCamera: "chase",
  });
}

/* ------------------------------------------------------------------ */
/* Hangar                                                              */
/* ------------------------------------------------------------------ */
function openHangar() {
  if (!hangar.built) buildHangarSkeleton();
  hangar.aircraftId = state.settings.selection.aircraftId;
  hangar.liveryId = state.settings.selection.liveryId;
  renderHangar();
}

function buildHangarSkeleton() {
  hangar.built = true;
  const root = qs("#screen-hangar");
  root.innerHTML = `
    <div class="subpage hangar-page">
      <header class="sub-top">
        <button class="icon-btn" data-back="menu" aria-label="Back to menu">${icon("back")}</button>
        <div class="sub-title"><div class="sub-kicker">AIRCRAFT &amp; LIVERY HANGAR</div><h1>Choose your aircraft</h1></div>
        <div class="sub-actions"><button class="btn small primary" id="hg-fly-top">Fly this aircraft</button></div>
      </header>
      <div class="hangar-layout">
        <div class="hangar-preview-card">
          <canvas id="hangar-canvas"></canvas>
          <div class="hg-badge" id="hg-badge"></div>
          <div class="hg-status" id="hg-status">Preparing hangar…</div>
          <div class="hg-preview-meta" id="hg-preview-meta"></div>
          <div class="hg-hint">Drag to orbit · Pinch to zoom</div>
        </div>
        <div class="hangar-controls">
          <section class="card">
            <div class="card-head"><h3>Variant</h3><div class="seg small" id="hg-family-tabs"></div></div>
            <div class="variant-grid" id="hg-variants"></div>
          </section>
          <section class="card">
            <div class="card-head"><h3>Livery</h3><div class="seg small wrap" id="hg-livery-tabs"></div></div>
            <div class="livery-grid" id="hg-liveries"></div>
            <div class="livery-import">
              <input id="hg-url" type="text" inputmode="url" placeholder="Paste a PNG / JPG URL">
              <button class="btn small" id="hg-url-btn">Import from URL</button>
              <button class="btn small accent" id="hg-file-btn">Import PNG from Files</button>
              <input id="hg-file" type="file" accept="image/png,image/jpeg,image/webp" hidden>
              <p class="hint">Your image wraps around the fuselage, windows and titles are added automatically. Stored on this device only.</p>
            </div>
          </section>
          <section class="card">
            <div class="card-head"><h3>Specifications</h3><span class="hint" id="hg-eng-opt"></span></div>
            <div id="hg-specs" class="spec-table"></div>
          </section>
          <div class="hg-actions">
            <button class="btn primary" id="hg-select">Select aircraft</button>
            <button class="btn" id="hg-fly">Fly now</button>
            <button class="btn ghost" id="hg-final">Fly final approach</button>
          </div>
        </div>
      </div>
    </div>`;
  qs("[data-back]", root).addEventListener("click", () => setScreen("menu"));
  qs("#hg-family-tabs", root).addEventListener("click", (e) => {
    const b = e.target.closest("[data-family]"); if (!b) return;
    hangar.family = b.dataset.family; renderHangar(); haptic("light");
  });
  qs("#hg-livery-tabs", root).addEventListener("click", (e) => {
    const b = e.target.closest("[data-livgroup]"); if (!b) return;
    hangar.liveryGroup = b.dataset.livgroup; renderHangar(); haptic("light");
  });
  qs("#hg-variants", root).addEventListener("click", (e) => {
    const b = e.target.closest("[data-ac]"); if (!b) return;
    chooseHangarAircraft(b.dataset.ac);
  });
  qs("#hg-liveries", root).addEventListener("click", (e) => {
    const del = e.target.closest("[data-del-liv]");
    if (del) {
      e.stopPropagation();
      removeCustomLivery(del.dataset.delLiv);
      state.customLiveries = loadCustomLiveries();
      const ac = getAircraft(hangar.aircraftId);
      const list = liveriesFor(ac, state.customLiveries);
      if (!list.some((l) => l.id === hangar.liveryId)) hangar.liveryId = list[0]?.id || "blank";
      commitHangarSelection(); renderHangar(); toast("Custom livery removed", "info"); haptic("light");
      return;
    }
    const b = e.target.closest("[data-liv]"); if (!b) return;
    hangar.liveryId = b.dataset.liv;
    commitHangarSelection(); renderHangar(); haptic("light"); audio.oneShot("click");
  });
  qs("#hg-select", root).addEventListener("click", () => { commitHangarSelection(); toast("Aircraft selected — ready for your next flight", "ok"); haptic("medium"); });
  qs("#hg-fly", root).addEventListener("click", () => flyFromHangar("runway"));
  qs("#hg-fly-top", root).addEventListener("click", () => flyFromHangar("runway"));
  qs("#hg-final", root).addEventListener("click", () => flyFromHangar("final10"));
  const fileInput = qs("#hg-file", root), urlInput = qs("#hg-url", root);
  qs("#hg-file-btn", root).addEventListener("click", () => fileInput.click());
  fileInput.addEventListener("change", async () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    await importLiveryFile(file, file.name.replace(/\.[a-z0-9]+$/i, ""));
    fileInput.value = "";
  });
  qs("#hg-url-btn", root).addEventListener("click", async () => {
    const url = urlInput.value.trim();
    if (!/^https?:\/\//i.test(url)) { toast("Paste a full image URL that starts with http", "warn"); return; }
    toast("Downloading livery image…", "info", 1800);
    try {
      const res = await fetch(url, { mode: "cors" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      if (!/^image\//.test(blob.type)) throw new Error("URL is not an image");
      if (blob.size > 12 * 1024 * 1024) throw new Error("Image is larger than 12 MB");
      const file = new File([blob], "livery" + (blob.type === "image/png" ? ".png" : ".jpg"), { type: blob.type });
      await importLiveryFile(file, "Custom livery");
      urlInput.value = "";
    } catch (err) {
      toast("Could not download image (" + (err.message || "CORS blocked") + "). Save it to Files, then use Import PNG.", "error", 4200);
    }
  });
}

async function importLiveryFile(file, name) {
  try {
    const { dataUrl } = await processLiveryFile(file);
    const custom = addCustomLivery({ name: name || "Custom Livery", dataUrl });
    state.customLiveries = loadCustomLiveries();
    hangar.liveryGroup = "all";
    hangar.liveryId = custom.id;
    commitHangarSelection();
    renderHangar();
    toast(`Livery "${custom.name}" imported`, "ok");
    haptic("success");
  } catch (err) {
    toast(err?.message || "Could not import this image", "error", 3200);
  }
}

function chooseHangarAircraft(id) {
  const ac = getAircraft(id);
  if (!ac) return;
  hangar.aircraftId = ac.id;
  const list = liveriesFor(ac, state.customLiveries);
  if (!list.some((l) => l.id === hangar.liveryId)) hangar.liveryId = list[0]?.id || "blank";
  hangar.liveryGroup = "all";
  commitHangarSelection(); renderHangar(); haptic("light"); audio.oneShot("click");
}
function commitHangarSelection() {
  state.settings.selection.aircraftId = hangar.aircraftId;
  state.settings.selection.liveryId = hangar.liveryId;
  saveSettings(state.settings);
}
function flyFromHangar(mode) {
  commitHangarSelection();
  const sel = state.settings.selection;
  const ac = selectedAircraft();
  launchFlight({ mode, depCode: sel.origin, arrCode: sel.dest, load: loadFromSelection(ac), initialCamera: "chase" });
}

function renderHangar() {
  if (!hangar.built) return;
  const root = qs("#screen-hangar");
  const ac = getAircraft(hangar.aircraftId);
  const avail = liveriesFor(ac, state.customLiveries);
  if (!avail.some((l) => l.id === hangar.liveryId)) hangar.liveryId = avail[0]?.id || "blank";
  const liv = avail.find((l) => l.id === hangar.liveryId) || avail[0] || getLivery("blank");
  // Family tabs
  qs("#hg-family-tabs", root).innerHTML = ["All", "A330", "B737"].map((f) => `<button data-family="${f}" class="${hangar.family === f ? "active" : ""}">${f === "All" ? "All 20" : f === "A330" ? "Airbus A330" : "Boeing 737"}</button>`).join("");
  const acs = aircraftList.filter((a) => hangar.family === "All" || a.family === hangar.family);
  qs("#hg-variants", root).innerHTML = acs.map((a) => {
    const badge = a.role === "oversized" ? "CARGO" : a.role === "tanker" ? "TANKER" : a.role === "freighter" ? "FREIGHTER" : a.generation === "NEO" || a.generation === "MAX" ? a.generation : a.generation === "Original" ? "ORIGINAL" : a.generation === "Classic" ? "CLASSIC" : "NG";
    return `<button class="variant-chip ${a.id === ac.id ? "active" : ""}" data-ac="${esc(a.id)}"><b>${esc(a.name.replace(/^Airbus |^Boeing /, ""))}</b><span>${esc(badge)} · ${a.lengthM} m</span></button>`;
  }).join("");
  // Livery group tabs
  const groups = [{ id: "all", label: "All" }];
  for (const g of ["airline", "cargo", "factory", "special"]) {
    const count = avail.filter((l) => l.group === g || (g === "airline" && l.cargo && l.group === "airline")).length;
    if (count > 0) groups.push({ id: g, label: { airline: "Airlines", cargo: "Cargo", factory: "Factory", special: "Special" }[g] });
  }
  if (avail.some((l) => l.custom)) groups.push({ id: "custom", label: "Custom" });
  if (!groups.some((g) => g.id === hangar.liveryGroup)) hangar.liveryGroup = "all";
  qs("#hg-livery-tabs", root).innerHTML = groups.map((g) => `<button data-livgroup="${g.id}" class="${hangar.liveryGroup === g.id ? "active" : ""}">${g.label}</button>`).join("");
  const shown = avail.filter((l) => {
    if (hangar.liveryGroup === "all") return true;
    if (hangar.liveryGroup === "custom") return !!l.custom;
    if (hangar.liveryGroup === "cargo") return !!l.cargo;
    return l.group === hangar.liveryGroup && (hangar.liveryGroup !== "airline" || !l.cargo);
  });
  qs("#hg-liveries", root).innerHTML = shown.map((l) => {
    const c = l.colors || {};
    const style = l.custom
      ? `background-image:url('${esc(l.customImage)}');background-size:cover;background-position:center`
      : `background:linear-gradient(160deg, ${esc(c.base || "#fff")} 0 46%, ${esc(c.belly || c.base || "#dde")} 46% 58%, ${esc(c.stripe || c.tail || "#48f")} 58% 64%, ${esc(c.base || "#fff")} 64% 100%)`;
    const tailStyle = `background:linear-gradient(135deg, ${esc(c.tail || "#234")} 0 55%, ${esc(c.tail2 || c.accent || "#fc3")} 55% 100%)`;
    return `<button class="livery-tile ${l.id === liv.id ? "active" : ""}" data-liv="${esc(l.id)}" title="${esc(l.name)}">
      <span class="liv-swatch" style="${style}"><i class="liv-tail" style="${tailStyle}"><em>${l.custom ? "" : esc(l.mark || "")}</em></i>${l.custom ? `<span class="liv-del" data-del-liv="${esc(l.id)}" title="Delete custom livery">×</span>` : ""}</span>
      <span class="liv-name">${esc(l.name)}</span>
      <span class="liv-meta">${l.custom ? "CUSTOM" : (l.cargo ? "CARGO" : (l.country || l.group || "").toUpperCase())}</span>
    </button>`;
  }).join("");
  // Badges + meta
  qs("#hg-badge", root).innerHTML = `<span class="badge live">${esc(ac.family)} · ${esc(ac.generation || "")}</span><span class="badge">${esc(ac.badge || ac.role)}</span>`;
  qs("#hg-preview-meta", root).innerHTML = `<div class="hg-meta-main"><b>${esc(ac.name)}</b><span>${esc(liv.name)}</span></div><div class="hg-meta-chips"><span>${esc(ac.engines.model)}</span><span>${ac.engines.count} × ${Math.round(ac.engines.thrustKN)} kN</span><span>M ${ac.cruiseMach.toFixed(2)}</span><span>${ac.rangeNm.toLocaleString("en-US")} NM</span></div>`;
  qs("#hg-eng-opt", root).textContent = ac.engines.option || ac.engines.model;
  // Specs
  const rows = [
    ["Length", `${ac.lengthM.toFixed(2)} m`], ["Wingspan", `${ac.wingspanM.toFixed(2)} m`], ["Height", `${ac.heightM.toFixed(2)} m`],
    ["MTOW", `${ac.mtowKg.toLocaleString("en-US")} kg`], ["OEW", `${ac.oewKg.toLocaleString("en-US")} kg`], ["Max payload", `${ac.maxPayloadKg.toLocaleString("en-US")} kg`],
    ["Fuel capacity", ac.fuelCapacityDisplay ? esc(ac.fuelCapacityDisplay) : `${ac.fuelCapacityKg.toLocaleString("en-US")} kg`],
    ["Range", `${ac.rangeNm.toLocaleString("en-US")} NM`], ["Cruise", `Mach ${ac.cruiseMach.toFixed(2)} · ${ac.cruiseKt} kt`], ["Service ceiling", `${ac.ceilingFt.toLocaleString("en-US")} ft`],
    ["Engines", `${esc(ac.engines.model)} · ${ac.engines.count} × ${Math.round(ac.engines.thrustKN)} kN${ac.engines.bypass ? ` · bypass ${ac.engines.bypass.toFixed(1)}` : ""}`],
    ["Wing", `${ac.wing.wingAreaM2} m² · AR ${ac.wing.aspectRatio} · sweep ${ac.wing.sweepDeg}°`],
    ["V-speeds", `V1 ${ac.vSpeeds.v1} · VR ${ac.vSpeeds.vr} · V2 ${ac.vSpeeds.v2} · VREF ${ac.vSpeeds.vref} kt`],
    ["MMO / VMO", `M ${ac.vSpeeds.mmo.toFixed(2)} / ${ac.vSpeeds.vmo} kt`],
  ];
  qs("#hg-specs", root).innerHTML = rows.map(([k, v]) => `<div><span>${k}</span><b>${v}</b></div>`).join("");
  commitHangarSelection();
  // 3D preview
  clearTimeout(hangarPreviewTimer);
  qs("#hg-status", root).textContent = "Building aircraft…";
  hangarPreviewTimer = setTimeout(() => { ensureHangarPreview()?.setAircraft(ac, liv, liv.customImage || null); }, 60);
}

function ensureHangarPreview() {
  if (hangarPreview) return hangarPreview;
  const canvas = qs("#hangar-canvas");
  if (!canvas) return null;
  try {
    hangarPreview = new HangarPreview(canvas, { onStatus: (t) => { const el = qs("#hg-status"); if (el) el.textContent = t; } });
  } catch (err) {
    console.error("Hangar preview init failed", err);
    toast("3D preview unavailable: " + (err?.message || "WebGL error"), "warn");
  }
  return hangarPreview;
}
function destroyHangar() {
  clearTimeout(hangarPreviewTimer);
  if (hangarPreview) { try { hangarPreview.dispose(); } catch { /* ignore */ } hangarPreview = null; }
}

/* ------------------------------------------------------------------ */
/* Settings                                                            */
/* ------------------------------------------------------------------ */
function segButtons(attr, values, current) {
  return values.map(([v, label]) => `<button data-${attr}="${v}" class="${current === v ? "active" : ""}">${label}</button>`).join("");
}
function toggleRow(path, title, desc) {
  const parts = path.split(".");
  let v = state.settings;
  for (const p of parts) v = v?.[p];
  return `<label class="toggle-row"><div><b>${title}</b><span>${desc}</span></div><input type="checkbox" data-toggle="${path}" ${v ? "checked" : ""}><i></i></label>`;
}
function renderSettings() {
  const root = qs("#screen-settings");
  const s = state.settings;
  root.innerHTML = `
    <div class="subpage settings-page">
      <header class="sub-top">
        <button class="icon-btn" data-back="menu" aria-label="Back to menu">${icon("back")}</button>
        <div class="sub-title"><div class="sub-kicker">SETTINGS</div><h1>Simulator preferences</h1></div>
        <div class="sub-actions"><button class="btn small ghost" id="set-reset">Reset defaults</button></div>
      </header>
      <div class="settings-grid">
        <section class="card">
          <h3>Graphics quality</h3>
          <p class="hint">Higher quality streams sharper satellite imagery, denser terrain and more clouds. Lower settings use less battery and memory.</p>
          <div class="seg" id="set-quality">${segButtons("quality", [["low", "Low"], ["medium", "Medium"], ["high", "High"], ["ultra", "Ultra"]], s.quality)}</div>
          <p class="hint" id="set-quality-note"></p>
          ${toggleRow("perfOverlay", "Performance overlay", "Shows FPS, 1% low, GPU / CPU / JS frame times, memory, cached tiles and render scale during flight. Off by default.")}
          ${toggleRow("showClouds", "Volumetric-style clouds", "Use the METAR cloud base and coverage to place cloud layers near the airport.")}
          ${toggleRow("osmBuildings", "OpenStreetMap 3D buildings", "Extrude real OSM buildings and taxiways near the airport (Overpass API, best effort).")}
          <div class="seg-label"><span>Map style</span></div>
          <div class="seg" id="set-mapstyle">${segButtons("mapstyle", [["satellite", "Satellite imagery"], ["street", "OpenStreetMap streets"]], s.mapStyle)}</div>
        </section>

        <section class="card">
          <h3>Controls</h3>
          <div class="seg" id="set-control">${segButtons("control", [["buttons", "Buttons"], ["joystick", "Virtual joystick"], ["tilt", "Tilt / gyroscope"]], s.controlMode)}</div>
          <p class="hint">Buttons work everywhere. Tilt steering needs motion access on iOS and a calibration in level position after takeoff setup.</p>
          <label class="slider-row"><span>Tilt sensitivity <b id="set-tilt-val">${Number(s.tiltSensitivity).toFixed(1)}×</b></span><input id="set-tilt" type="range" min="0.4" max="2" step="0.1" value="${s.tiltSensitivity}"></label>
          ${toggleRow("invertPitch", "Invert pitch axis", "Push forward to pitch up (joystick / tilt).")}
          ${toggleRow("haptics", "Haptic feedback", "UIKit haptics on iOS for gear lock, runway bumps, touchdown and stall stick-shaker.")}
        </section>

        <section class="card">
          <h3>Units, time &amp; weather</h3>
          <div class="seg-label"><span>Units</span></div>
          <div class="seg" id="set-units">${segButtons("units", [["aviation", "Aviation · kt / ft / hPa"], ["metric", "Metric · km/h / m / hPa"]], s.units)}</div>
          <p class="hint" id="unit-note"></p>
          <div class="seg-label"><span>Time of day on the globe</span></div>
          <div class="seg wrap" id="set-time">${segButtons("time", [["live", "Live UTC"], ["dawn", "Dawn"], ["day", "Day"], ["dusk", "Dusk"], ["night", "Night"]], s.timePreset)}</div>
          <p class="hint">Time of day sets the real sun position for the airport's longitude. Live weather always comes from NOAA METAR / TAF, or is simulated when offline.</p>
        </section>

        <section class="card">
          <h3>Audio &amp; traffic</h3>
          <label class="slider-row"><span>Master volume <b id="set-vol-val">${Math.round(s.volume * 100)}%</b></span><input id="set-volume" type="range" min="0" max="1" step="0.05" value="${s.volume}"></label>
          ${toggleRow("sound", "Engine, wind and cockpit sounds", "Procedural Web Audio jet engines, wind, reverse roar, gear and touchdown sounds.")}
          ${toggleRow("speech", "GPWS voice callouts", "Altitude callouts, Retard, Minimums, Stall and warnings through iOS speech.")}
          ${toggleRow("showTraffic", "Live air traffic (OpenSky ADS-B)", "Shows real aircraft near the airport. Falls back to local AI traffic when the free OpenSky API is busy.")}
        </section>

        <section class="card">
          <h3>Realism assists</h3>
          ${toggleRow("assists.stability", "Flight stability augmentation", "Gentle damping that helps touch controls feel steady on a phone.")}
          ${toggleRow("assists.autoTrim", "Automatic trim", "Keeps the aircraft in trim as speed and configuration change.")}
          ${toggleRow("assists.autoSpoilers", "Auto ground spoilers", "Armed spoilers deploy automatically at touchdown.")}
          <p class="hint">Manual flight, flaps, gear, spoilers, autobrake, parking brake, autopilot and failures always remain fully available.</p>
        </section>

        <section class="card">
          <h3>Data &amp; storage</h3>
          <p class="hint">Custom liveries: <b>${state.customLiveries.length}</b> · Logbook entries: <b>${loadLogbook().length}</b> · Native iOS shell: <b>${Bridge.isNative ? "yes" : "browser preview"}</b></p>
          <div class="btn-row">
            <button class="btn small" id="set-clear-wx">Clear weather cache</button>
            <button class="btn small" id="set-clear-liv">Remove custom liveries</button>
            <button class="btn small" id="set-clear-log">Clear logbook</button>
          </div>
        </section>

        <section class="card about-card">
          <h3>About RMFS</h3>
          <p class="hint">Real Mobile Flight Simulator · version 1.0.0 · MIT License. An open-source SwiftUI + WKWebView shell around a CesiumJS 3D globe, with a 6-DOF flight model and an Airbus A330 / Boeing 737 fleet.</p>
          <p class="hint">Data: OurAirports (airports, runways, frequencies), Esri World Imagery &amp; World Elevation (keyless), OpenStreetMap / Overpass, NOAA Aviation Weather Center (METAR / TAF), OpenSky Network (ADS-B). Natural Earth outlines via world-atlas. <b>Not for real-world navigation or flight training.</b></p>
          <button class="link-btn" id="set-about">Open credits →</button>
        </section>
      </div>
    </div>`;
  const qnotes = {
    low: "Low: 62% render scale, fewer tiles, 30 FPS friendly. Best for older iPhones.",
    medium: "Medium: 80% render scale and clouds. Recommended default for iPhone.",
    high: "High: full render scale, sharper terrain and more clouds.",
    ultra: "Ultra: maximum detail, tile cache and traffic. Needs a recent iPhone or iPad.",
  };
  qs("#set-quality-note", root).textContent = qnotes[s.quality] || "";
  qs("#unit-note", root).textContent = s.units === "aviation" ? "Instruments show knots, feet and hPa. Altitude and speed readouts stay in aviation units inside the cockpit." : "Flight planner and summaries show km/h, metres and hPa where available; the PFD stays in aviation units.";
  qs("[data-back]", root).addEventListener("click", () => setScreen("menu"));
  qs("#set-quality", root).addEventListener("click", (e) => {
    const b = e.target.closest("[data-quality]"); if (!b) return;
    s.quality = b.dataset.quality; applySettingChange(); renderSettings(); toast(`Graphics quality: ${s.quality.toUpperCase()}`, "ok", 1600);
  });
  qs("#set-control", root).addEventListener("click", (e) => {
    const b = e.target.closest("[data-control]"); if (!b) return;
    s.controlMode = b.dataset.control;
    if (s.controlMode === "tilt") {
      const D = window.DeviceOrientationEvent;
      if (D && typeof D.requestPermission === "function") D.requestPermission().then((r) => toast(r === "granted" ? "Motion access granted" : "Motion denied — flight falls back to buttons", r === "granted" ? "ok" : "warn")).catch(() => {});
    }
    applySettingChange(); renderSettings();
  });
  qs("#set-mapstyle", root).addEventListener("click", (e) => {
    const b = e.target.closest("[data-mapstyle]"); if (!b) return;
    s.mapStyle = b.dataset.mapstyle; applySettingChange(); renderSettings();
    engine?.setMapStyle(s.mapStyle);
  });
  qs("#set-units", root).addEventListener("click", (e) => {
    const b = e.target.closest("[data-units]"); if (!b) return;
    s.units = b.dataset.units; applySettingChange(); renderSettings();
  });
  qs("#set-time", root).addEventListener("click", (e) => {
    const b = e.target.closest("[data-time]"); if (!b) return;
    s.timePreset = b.dataset.time; applySettingChange(); renderSettings();
    toast(`Time preset: ${s.timePreset}`, "ok", 1500);
  });
  qsa("input[data-toggle]", root).forEach((inp) => inp.addEventListener("change", () => {
    const parts = inp.dataset.toggle.split(".");
    let obj = s; for (let i = 0; i < parts.length - 1; i++) obj = obj[parts[i]];
    obj[parts[parts.length - 1]] = inp.checked;
    applySettingChange();
    haptic("light");
  }));
  const tilt = qs("#set-tilt", root);
  tilt.addEventListener("input", () => { s.tiltSensitivity = Number(tilt.value); qs("#set-tilt-val", root).textContent = `${s.tiltSensitivity.toFixed(1)}×`; saveSettings(s); });
  const vol = qs("#set-volume", root);
  vol.addEventListener("input", () => { s.volume = Number(vol.value); qs("#set-vol-val", root).textContent = `${Math.round(s.volume * 100)}%`; audio.setVolume(s.volume); saveSettings(s); });
  qs("#set-reset", root).addEventListener("click", () => {
    const keepSel = s.selection;
    state.settings = { ...JSON.parse(JSON.stringify(DEFAULT_SETTINGS)), selection: keepSel };
    applySettingChange(); renderSettings(); toast("Settings reset to defaults", "ok");
  });
  qs("#set-clear-wx", root).addEventListener("click", () => {
    try { for (const k of Object.keys(localStorage)) if (k.startsWith("rmfs.weather.")) localStorage.removeItem(k); } catch { /* ignore */ }
    toast("Weather cache cleared", "ok");
  });
  qs("#set-clear-liv", root).addEventListener("click", () => {
    state.customLiveries.forEach((c) => removeCustomLivery(c.id));
    state.customLiveries = loadCustomLiveries();
    const ac = selectedAircraft();
    if (!liveriesFor(ac, state.customLiveries).some((l) => l.id === s.selection.liveryId)) s.selection.liveryId = liveriesFor(ac, state.customLiveries)[0]?.id || "blank";
    saveSettings(s); renderSettings(); toast("Custom liveries removed", "ok");
  });
  qs("#set-clear-log", root).addEventListener("click", () => { clearLogbook(); renderSettings(); toast("Logbook cleared", "ok"); });
  qs("#set-about", root).addEventListener("click", showAbout);
}
function applySettingChange() {
  const s = state.settings;
  saveSettings(s);
  engine?.setResolutionQuality(s.quality);
  engine?.setMapStyle(s.mapStyle);
  engine?.setOsmEnrichment(s.osmBuildings);
  engine?.setCloudDisplay(s.showClouds);
  flight?.applyPerfSetting?.();
  audio?.setEnabled(s.sound);
  audio?.setVolume(s.volume);
}

/* ------------------------------------------------------------------ */
/* Logbook                                                             */
/* ------------------------------------------------------------------ */
function renderLogbook() {
  const root = qs("#screen-logbook");
  const list = loadLogbook();
  const count = list.length;
  const totalSec = list.reduce((a, e) => a + (e.durationSec || 0), 0);
  const butter = list.filter((e) => e.rating === "Butter").length;
  const avgFpm = count ? Math.round(list.reduce((a, e) => a + Math.abs(e.fpm || 0), 0) / count) : 0;
  const best = count ? Math.min(...list.map((e) => Math.abs(e.fpm || 0))) : 0;
  root.innerHTML = `
    <div class="subpage logbook-page">
      <header class="sub-top">
        <button class="icon-btn" data-back="menu" aria-label="Back to menu">${icon("back")}</button>
        <div class="sub-title"><div class="sub-kicker">FLIGHT LOGBOOK</div><h1>Your completed flights</h1></div>
        <div class="sub-actions">${count ? '<button class="btn small ghost" id="log-clear">Clear logbook</button>' : ""}</div>
      </header>
      <div class="log-stats">
        <div class="stat-card"><span>Flights</span><b>${count}</b></div>
        <div class="stat-card"><span>Total flight time</span><b>${formatDuration(totalSec / 60)}</b></div>
        <div class="stat-card"><span>Butter landings</span><b>${butter}</b></div>
        <div class="stat-card"><span>Average touchdown</span><b>${count ? "−" + avgFpm + " fpm" : "—"}</b></div>
        <div class="stat-card"><span>Best touchdown</span><b>${count ? "−" + best + " fpm" : "—"}</b></div>
      </div>
      ${count === 0 ? `
        <div class="empty-state card">
          <div class="empty-icon">${icon("book")}</div>
          <h3>No flights yet</h3>
          <p>Complete a landing and RMFS saves the aircraft, livery, flight time, touchdown rate and landing score here.</p>
          <button class="btn primary" id="log-fly">Fly your first flight</button>
        </div>` : `
        <div class="log-list">
          ${list.map((e) => {
            const cls = e.rating === "Butter" ? "butter" : e.rating === "Smooth" ? "smooth" : e.rating === "Firm" ? "firm" : "hard";
            const stars = "★".repeat(Math.max(0, Math.min(5, e.stars || 0))) + "☆".repeat(Math.max(0, 5 - (e.stars || 0)));
            return `<article class="log-entry">
              <div class="log-route"><b>${esc(e.dep)}</b><i></i><span>${esc(e.arr)}</span></div>
              <div class="log-main">
                <div class="log-ac"><b>${esc(e.aircraft)}</b><span>${esc(e.livery)}${e.runway ? ` · RWY ${esc(e.runway)}` : ""}</span></div>
                <div class="log-meta"><span>${fmtDate(e.date)}</span><span>${formatDuration((e.durationSec || 0) / 60)}</span><span>Max ${Math.round(e.maxAltFt || 0).toLocaleString("en-US")} ft</span><span>Centerline ${e.centerlineM ?? 0} m</span></div>
              </div>
              <div class="log-rate ${cls}"><b>${esc(e.rating || "—")}</b><span class="stars">${stars}</span><span>${Math.round(e.fpm || 0)} fpm · ${e.score ?? "—"}/100</span></div>
            </article>`;
          }).join("")}
        </div>`}
    </div>`;
  qs("[data-back]", root).addEventListener("click", () => setScreen("menu"));
  qs("#log-fly", root)?.addEventListener("click", () => { const sel = state.settings.selection; launchFlight({ mode: "runway", depCode: sel.origin, arrCode: sel.dest, load: loadFromSelection(selectedAircraft()), initialCamera: "chase" }); });
  qs("#log-clear", root)?.addEventListener("click", () => {
    const m = openModal(`<div class="confirm-modal"><h2>Clear logbook?</h2><p>This removes all ${count} saved flights from this device. It cannot be undone.</p><div class="summary-actions"><button class="btn primary danger" id="cf-yes">Clear logbook</button><button class="btn ghost" id="cf-no">Cancel</button></div></div>`, { className: "confirm-backdrop" });
    qs("#cf-yes", m.el).addEventListener("click", () => { clearLogbook(); m.close(true); renderLogbook(); toast("Logbook cleared", "ok"); });
    qs("#cf-no", m.el).addEventListener("click", () => m.close(true));
  });
}

/* ------------------------------------------------------------------ */
/* About                                                               */
/* ------------------------------------------------------------------ */
function showAbout() {
  openModal(`
    <div class="about-modal">
      <button class="icon-btn modal-close" data-close-modal aria-label="Close">✕</button>
      <div class="sub-kicker">ABOUT</div>
      <h2>RMFS — Real Mobile Flight Simulator</h2>
      <p>An open-source iOS flight simulator. The app is a SwiftUI + WKWebView shell with a native bridge for haptics, speech, storage and orientation. The flight world is a CesiumJS 3D globe with a 6-DOF flight model, a full Airbus A330 and Boeing 737 fleet, a modular livery engine and a glass cockpit overlay.</p>
      <div class="about-grid">
        <div><b>Airports &amp; runways</b><span>OurAirports open data: ${airports.length} airports, real thresholds, headings, widths, surfaces, frequencies and navaids.</span></div>
        <div><b>Imagery &amp; terrain</b><span>Esri World Imagery and World Elevation 3D (keyless). Optional OpenStreetMap street tiles.</span></div>
        <div><b>Buildings &amp; taxiways</b><span>OpenStreetMap via the Overpass API, with real building heights/levels near the active airport.</span></div>
        <div><b>Weather</b><span>NOAA Aviation Weather Center METAR &amp; TAF, keyless. Wind, gusts, clouds, visibility, temperature and QNH drive weather visuals and flight physics.</span></div>
        <div><b>Traffic</b><span>Optional OpenSky Network live ADS-B near the airport, with a local AI fallback.</span></div>
        <div><b>Map outlines</b><span>Natural Earth 1:110m countries via world-atlas, rendered with d3-geo.</span></div>
        <div><b>Aircraft</b><span>20 variants across the Airbus A330 and Boeing 737 families, each with its own dimensions, mass, engines, V-speeds and procedural 3D geometry + livery textures.</span></div>
        <div><b>License</b><span>MIT. Built with CesiumJS, Three.js, Vite, SwiftUI and XcodeGen.</span></div>
      </div>
      <p class="disclaimer"><b>Disclaimer:</b> RMFS is for entertainment and education. It is not a certified training device and must not be used for real-world navigation or flight operations. Always follow real charts, NOTAMs and ATC instructions in the air.</p>
      <div class="btn-row"><button class="btn primary" data-close-modal>Close</button></div>
    </div>`, { className: "about-backdrop", dismissible: true }).el.querySelectorAll("[data-close-modal]").forEach((b) => b.addEventListener("click", () => closeModal()));
}

/* ------------------------------------------------------------------ */
/* Scripted evidence capture hook (CI screenshots)                     */
/* ------------------------------------------------------------------ */
// Deterministic weather objects keep captures repeatable offline (no NOAA / Overpass calls).
const CAPTURE_WEATHER = {
  clear: {
    source: "SIMULATED", icao: "LOWI", stationName: "Innsbruck", obsTime: "2026-06-21T12:00:00Z",
    rawMetar: "RMFS CAPTURE LOWI 08004KT 9999 CAVOK 18/08 Q1013", rawTaf: "",
    windDirDeg: 80, windSpeedKt: 4, windGustKt: 4, windVariable: false, visibilityKm: 12,
    clouds: [{ cover: "CAVOK", baseFt: 12000 }], cloudCoverPct: 0, cloudBaseFt: 12000, ceilingFt: null,
    tempC: 18, dewC: 8, qnhHpa: 1013, precip: 0, precipType: "none", weatherLabel: "Dry",
    turbulence: 0.03, flightCategory: "VFR", altimeterInHg: 29.92,
  },
  overcast: {
    source: "SIMULATED", icao: "LOWI", stationName: "Innsbruck", obsTime: "2026-06-21T12:00:00Z",
    rawMetar: "RMFS CAPTURE LOWI 08008KT 6000 RA OVC032 11/09 Q1008", rawTaf: "",
    windDirDeg: 80, windSpeedKt: 8, windGustKt: 12, windVariable: false, visibilityKm: 6,
    clouds: [{ cover: "OVC", baseFt: 3200 }], cloudCoverPct: 100, cloudBaseFt: 3200, ceilingFt: 3200,
    tempC: 11, dewC: 9, qnhHpa: 1008, precip: 0.55, precipType: "rain", weatherLabel: "Rain showers",
    turbulence: 0.25, flightCategory: "MVFR", altimeterInHg: 29.77,
  },
};

function installCaptureHook() {
  const waitFrames = (n) => new Promise((res) => { let i = 0; const f = () => (++i >= n ? res() : requestAnimationFrame(f)); requestAnimationFrame(f); });
  window.__RMFS_CAPTURE__ = {
    ready: true,
    weatherPresets: Object.keys(CAPTURE_WEATHER),
    async run(scene) {
      const s = state.settings;
      s.quality = scene.quality || "high";
      s.controlMode = "joystick";
      s.osmBuildings = false;
      s.showTraffic = false;
      s.sound = false; s.speech = false; s.haptics = false;
      s.showClouds = true;
      s.mapStyle = "satellite";
      s.timePreset = scene.timePreset || "day";
      s.perfOverlay = !!scene.perfOverlay;
      s.assists = { stability: true, autoTrim: true, autoSpoilers: true };
      s.selection.aircraftId = scene.aircraftId || "a330-300";
      s.selection.liveryId = scene.liveryId || "";
      s.selection.origin = scene.dep || "LOWI";
      s.selection.dest = scene.arr || scene.dep || "LOWI";
      saveSettings(s);
      engine.setResolutionQuality(s.quality);
      engine.setMapStyle(s.mapStyle);
      engine.setOsmEnrichment(false);
      engine.setCloudDisplay(true);
      if (typeof engine.setPostFxQuality === "function") engine.setPostFxQuality(s.quality);
      engine.clearCaptureCamera();
      const wx = CAPTURE_WEATHER[scene.weather] || CAPTURE_WEATHER.clear;
      const timeDate = scene.timeLocal ? new Date(scene.timeLocal) : null;
      const camera = scene.camera === "free" ? "chase" : (scene.camera || "chase");
      if (scene.timeDateOverride) s.timePreset = scene.timePreset || "day";
      await launchFlight({
        mode: scene.mode || "final3",
        depCode: scene.dep || "LOWI", arrCode: scene.arr || scene.dep || "LOWI",
        weatherDep: { ...wx }, weatherArr: { ...wx },
        initialCamera: camera, timeDate,
      });
      if (!flight || !flight.active || !flight.phase) throw new Error("Flight did not start for capture");
      const ph = flight.physics, st = ph.state, rwy = flight.runway;
      if (scene.teleport) {
        const t = scene.teleport;
        ph.resetFinal({ distanceNm: t.distNm ?? 3, speedKt: t.iasKt });
        if (t.altAglFt != null) st.pos.d = -(t.altAglFt * 0.3048);
        flight.touchdown = null; flight.summaryShown = false; flight.crashShown = false;
      }
      // Clean frame: no toasts, hints, autopilot panel or modals.
      const toastRoot = qs("#toast-root"); if (toastRoot) toastRoot.style.display = "none";
      const loadOv = qs("#loading-overlay"); if (loadOv) loadOv.classList.add("hidden");
      qs("#modal-root")?.replaceChildren();
      flight.el.mcp.classList.add("hidden");
      flight.setCamera(camera);
      flight.el.lookHint.classList.add("hidden");
      if (scene.orbit) Object.assign(engine.orbit, scene.orbit);
      if (scene.camera === "free") {
        const ca = scene.cameraAt || {};
        const p = rwy.pointAt(ca.alongM ?? 4, ca.crossM ?? 0);
        const ll = rwy.latLonFromLocal(p.n, p.e);
        const elevM = flight.phase.airport.elevM ?? (flight.phase.airport.elevFt || 0) * 0.3048;
        const groundM = await engine.groundHeightM(ll.lat, ll.lon, elevM);
        engine.setCaptureCamera({
          lat: ll.lat, lon: ll.lon, altM: groundM + (ca.altAglM ?? 2),
          headingDeg: rwy.headingDeg + (ca.headingOffsetDeg || 0), pitchDeg: ca.pitchDeg ?? -2.5, rollDeg: 0, fovDeg: ca.fovDeg || 55,
        });
      }
      if (scene.debugNoShadow && engine.viewer) engine.viewer.shadowMap.enabled = false;
      if (scene.debugNoFx) engine.setPostFxQuality("low");
      flight.frozen = !!scene.frozen;
      flight.applyPerfSetting();
      const tl = ph.getTelemetry(); const ctl = ph.getControls();
      flight._tl = tl;
      engine.updateAircraft(tl, ctl, 0.016);
      engine.updateCamera(tl, 0.016);
      flight._renderInstruments(tl);
      flight._updateHud(tl, ctl);
      await waitFrames(4);
      const stats = engine.getTileStats ? engine.getTileStats() : null;
      const capDep = getAirport(scene.dep || "LOWI") || getAirport("LOWI");
      const sunCesium = timeDate && capDep ? engine.sunLocalAngles(timeDate, capDep.lat, capDep.lon) : null;
      return { ok: true, camera: flight.camera, frozen: flight.frozen, quality: s.quality, timePreset: s.timePreset, timeUTC: timeDate ? timeDate.toISOString() : null, sunCesium, tiles: stats, tl: { lat: tl.lat, lon: tl.lon, altFt: tl.altFt, aglFt: tl.aglFt, iasKt: tl.iasKt, hdg: tl.headingDeg } };
    },
    async waitTilesStable({ quietMs = 2000, timeoutMs = 120000 } = {}) {
      const start = performance.now();
      let last = -1;
      let quietSince = performance.now();
      let st = engine.getTileStats ? engine.getTileStats() : { active: 0, cached: 0, loaded: true };
      while (performance.now() - start < timeoutMs) {
        st = engine.getTileStats ? engine.getTileStats() : { active: 0, cached: 0, loaded: true };
        const sig = `${st.active}|${st.cached}|${st.loaded ? 1 : 0}`;
        if (sig !== last || st.active > 0 || !st.loaded) { last = sig; quietSince = performance.now(); }
        else if (performance.now() - quietSince >= quietMs) return { ok: true, ...st, waitedMs: Math.round(performance.now() - start) };
        await new Promise((r) => setTimeout(r, 250));
      }
      return { ok: false, ...st, waitedMs: Math.round(performance.now() - start) };
    },
    warmup(on) { engine.setTileWarmup?.(!!on); },
    /** Re-seat the free camera on the terrain that is actually rendered now. */
    refineCamera(scene) {
      if (scene.camera !== "free" || !scene.cameraAt || !flight?.runway) return null;
      const rwy = flight.runway, ca = scene.cameraAt;
      const p = rwy.pointAt(ca.alongM ?? 4, ca.crossM ?? 0);
      const ll = rwy.latLonFromLocal(p.n, p.e);
      const h = engine.renderedGroundHeightM?.(ll.lat, ll.lon);
      if (h == null) return null;
      engine.setCaptureCamera({
        lat: ll.lat, lon: ll.lon, altM: h + (ca.altAglM ?? 2),
        headingDeg: rwy.headingDeg + (ca.headingOffsetDeg || 0), pitchDeg: ca.pitchDeg ?? -2.5, rollDeg: 0, fovDeg: ca.fovDeg || 55,
      });
      return { groundM: h, altM: h + (ca.altAglM ?? 2) };
    },
    perfStats() { return flight?.perf?.lastStats || null; },
    inspect() {
      const s = engine.viewer?.scene, g = s?.globe, l = s?.light;
      return {
        lighting: g?.enableLighting, dyn: g?.dynamicAtmosphereLighting, light: l?.constructor?.name, intensity: l?.intensity,
        clock: engine.viewer?.clock?.currentTime?.toString(), fadeOut: g?.lightingFadeOutDistance, fadeIn: g?.lightingFadeInDistance,
        terrain: !!g?._surface?._tileProvider?.terrainProvider,
        clouds: engine.clouds ? { enabled: engine.clouds.stage?.enabled, has: engine.clouds.hasClouds, scale: engine.clouds.textureScale, state: { ...engine.clouds.state } } : null,
        camH: engine.viewer?.camera?.positionCartographic?.height ?? null, acH: engine.viewer?.scene?.globe ? null : null,
      };
    },
    overlayText() { return qs("#perf-overlay")?.innerText || ""; },
  };
}

/* ------------------------------------------------------------------ */
/* Go                                                                  */
/* ------------------------------------------------------------------ */
window.addEventListener("error", (e) => console.error("RMFS runtime error", e.message));
init();
