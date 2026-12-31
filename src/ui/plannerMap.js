/**
 * Flight planner world map: real Natural Earth country outlines (world-atlas),
 * great-circle route, SID/STAR preview arcs and airport markers, drawn as SVG.
 */
import { geoNaturalEarth1, geoPath, geoGraticule10, geoInterpolate } from "d3-geo";
import { feature } from "topojson-client";
import countries110m from "world-atlas/countries-110m.json";
import { destinationPoint, initialBearing, haversineNm } from "../sim/geo.js";
import { airports } from "../data/index.js";

const W = 1000, H = 500;
const world = feature(countries110m, countries110m.objects.countries);
const sphere = { type: "Sphere" };
const projection = geoNaturalEarth1().fitExtent([[10, 10], [W - 10, H - 10]], sphere);
const path = geoPath(projection);
const graticule = geoGraticule10();

const countryPaths = world.features.map((f) => path(f)).filter(Boolean);
const spherePath = path(sphere);
const graticulePath = path(graticule);

export function createPlannerMap(svg, { onPick } = {}) {
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  svg.setAttribute("preserveAspectRatio", "xMidYMid meet");
  const NS = "http://www.w3.org/2000/svg";
  const mk = (tag, attrs = {}, parent = svg) => {
    const el = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    parent.appendChild(el);
    return el;
  };
  mk("defs", {}, svg).innerHTML = `
    <radialGradient id="pm-ocean" cx="50%" cy="45%" r="70%">
      <stop offset="0%" stop-color="#10263c"/><stop offset="70%" stop-color="#0a1624"/><stop offset="100%" stop-color="#060d16"/>
    </radialGradient>
    <linearGradient id="pm-route" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#3fd4ff"/><stop offset="100%" stop-color="#ff58dc"/>
    </linearGradient>
    <filter id="pm-glow" x="-50%" y="-50%" width="200%" height="200%">
      <feGaussianBlur stdDeviation="4" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge>
    </filter>`;
  mk("path", { d: spherePath, fill: "url(#pm-ocean)", stroke: "rgba(120,170,220,0.3)", "stroke-width": 1.2 });
  const gCountries = mk("g", { class: "pm-countries" });
  for (const d of countryPaths) mk("path", { d, fill: "#1a2c3e", stroke: "rgba(130,175,220,0.32)", "stroke-width": 0.6 }, gCountries);
  mk("path", { d: graticulePath, fill: "none", stroke: "rgba(120,170,220,0.10)", "stroke-width": 0.6 });

  // Highlighted airport dots (major), drawn on top of countries.
  const gDots = mk("g", { class: "pm-dots" });
  const featured = new Set(["LFPG", "KJFK", "EGLL", "KLAX", "RJTT", "OMDB", "WSSS", "EHAM", "EDDF", "LSZH", "VHHH", "YSSY", "KSFO", "KATL", "LEMD", "LIRF", "KORD", "KDFW", "KDEN", "SBGR", "FAOR", "CYYZ", "MMMX", "VIDP", "ZBAA", "ZSPD", "RKSI", "WIII", "YMML", "NZAA"]);
  for (const a of airports) {
    if (!featured.has(a.icao)) continue;
    const p = projection([a.lon, a.lat]);
    if (!p) continue;
    mk("circle", { cx: p[0].toFixed(1), cy: p[1].toFixed(1), r: 1.8, fill: "rgba(160,200,235,0.55)" }, gDots);
  }

  const gRoute = mk("g", { class: "pm-route" });
  const gSid = mk("g", { class: "pm-sidstar" });
  const gMarks = mk("g", { class: "pm-marks" });
  const hit = mk("rect", { x: 0, y: 0, width: W, height: H, fill: "transparent", class: "pm-hit" });
  const tip = mk("text", { x: 0, y: 0, class: "pm-tip", "text-anchor": "middle", opacity: 0 });

  const line = (pts, attrs, parent) => {
    const d = path({ type: "LineString", coordinates: pts });
    return mk("path", { d, fill: "none", ...attrs }, parent);
  };

  function render({ dep, arr, onPickMode = "arr" } = {}) {
    gRoute.innerHTML = ""; gSid.innerHTML = ""; gMarks.innerHTML = "";
    if (!dep) return;
    const routePts = dep === arr
      ? [[dep.lon, dep.lat]]
      : geoInterpolate([dep.lon, dep.lat], [arr.lon, arr.lat]);
    const coords = [];
    if (dep !== arr) {
      const N = 72;
      for (let i = 0; i <= N; i++) coords.push(routePts(i / N));
      line(coords, { stroke: "url(#pm-route)", "stroke-width": 4.5, "stroke-linecap": "round", opacity: 0.28, filter: "url(#pm-glow)" }, gRoute);
      line(coords, { stroke: "url(#pm-route)", "stroke-width": 2.2, "stroke-linecap": "round", "stroke-dasharray": "10 7", class: "pm-route-dash" }, gRoute);
      // SID preview: 28 NM off departure along initial great-circle bearing.
      const brg = initialBearing(dep.lat, dep.lon, arr.lat, arr.lon);
      const sid = [destinationPoint(dep.lat, dep.lon, brg, 6 * 1852), destinationPoint(dep.lat, dep.lon, brg, 18 * 1852), destinationPoint(dep.lat, dep.lon, brg, 32 * 1852)];
      line(sid.map((p) => [p.lon, p.lat]), { stroke: "rgba(120,240,200,0.75)", "stroke-width": 1.4, "stroke-dasharray": "3 4" }, gSid);
      // STAR preview: feeder from 36 NM out on the arrival bearing.
      const arrBrg = initialBearing(arr.lat, arr.lon, dep.lat, dep.lon);
      const star = [destinationPoint(arr.lat, arr.lon, arrBrg, 36 * 1852), destinationPoint(arr.lat, arr.lon, arrBrg, 20 * 1852), destinationPoint(arr.lat, arr.lon, arrBrg, 9 * 1852)];
      line(star.map((p) => [p.lon, p.lat]), { stroke: "rgba(255,140,230,0.8)", "stroke-width": 1.4, "stroke-dasharray": "3 4" }, gSid);
      // Midpoint label
      const mid = routePts(0.5); const mp = projection(mid);
      if (mp) {
        const nm = Math.round(haversineNm(dep.lat, dep.lon, arr.lat, arr.lon));
        mk("text", { x: mp[0], y: mp[1] - 10, class: "pm-midlabel", "text-anchor": "middle" }, gMarks).textContent = `${nm.toLocaleString("en-US")} NM`;
      }
    }
    const mark = (a, role, color) => {
      const p = projection([a.lon, a.lat]);
      if (!p) return;
      const g = mk("g", { class: "pm-marker", transform: `translate(${p[0].toFixed(1)},${p[1].toFixed(1)})` }, gMarks);
      mk("circle", { r: 13, fill: color, opacity: 0.18, filter: "url(#pm-glow)" }, g);
      mk("circle", { r: 6.5, fill: "#07131f", stroke: color, "stroke-width": 2.6 }, g);
      mk("circle", { r: 2.2, fill: color }, g);
      const anchor = p[0] > W * 0.82 ? "end" : p[0] < W * 0.18 ? "start" : "middle";
      const dx = anchor === "end" ? -10 : anchor === "start" ? 10 : 0;
      const t = mk("text", { x: dx, y: 25, "text-anchor": anchor, class: "pm-label" }, g);
      t.textContent = `${role === "dep" ? "DEP" : "ARR"}  ${a.icao} · ${a.city || a.name}`;
      if (role === "dep" && dep === arr) t.setAttribute("y", 25);
    };
    if (arr && arr !== dep) mark(arr, "arr", "#ff58dc");
    mark(dep, "dep", "#3fd4ff");
    void onPickMode;
  }

  function pick(evt) {
    if (!onPick) return;
    const rect = svg.getBoundingClientRect();
    const x = ((evt.clientX - rect.left) / rect.width) * W;
    const y = ((evt.clientY - rect.top) / rect.height) * H;
    const ll = projection.invert([x, y]);
    if (!ll || Number.isNaN(ll[0])) return;
    const [lon, lat] = ll;
    let best = null, bestD = Infinity;
    for (const a of airports) {
      const d = Math.hypot((a.lat - lat) * Math.cos(lat * Math.PI / 180), (a.lon - lon) * 2);
      // exclude outside reasonable screen distance (crossing the antimeridian can be far in lon)
      if (d < bestD) { bestD = d; best = a; }
    }
    if (best && bestD < 9) onPick(best);
  }
  hit.addEventListener("click", pick);
  hit.addEventListener("pointermove", (e) => {
    const rect = svg.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * W, y = ((e.clientY - rect.top) / rect.height) * H;
    const ll = projection.invert([x, y]);
    if (!ll) { tip.setAttribute("opacity", 0); return; }
    tip.setAttribute("opacity", 0.85);
    tip.setAttribute("x", Math.min(W - 70, Math.max(70, x)));
    tip.setAttribute("y", Math.max(16, y - 8));
    tip.textContent = `${Math.abs(ll[1]).toFixed(1)}°${ll[1] >= 0 ? "N" : "S"} ${Math.abs(ll[0]).toFixed(1)}°${ll[0] >= 0 ? "E" : "W"}`;
  });
  hit.addEventListener("pointerleave", () => tip.setAttribute("opacity", 0));

  return { render };
}
