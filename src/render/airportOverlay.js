import { latLonToLocal, localToLatLon, destinationPoint } from "../sim/geo.js";
import { hexToRgbCanvas } from "./colorUtil.js";

/**
 * Draws a high-resolution airport ground overlay (asphalt, markings, numbers) from
 * real OurAirports threshold data. Returns a data URL, a Cesium rectangle and metadata.
 */
export function buildAirportOverlay(airport) {
  const runways = airport.runways || [];
  if (!runways.length) return null;
  const anchor = { lat: airport.lat, lon: airport.lon };
  const ends = [];
  for (const r of runways) {
    for (const k of ["le", "he"]) {
      const e = r[k];
      if (e && e.lat != null) ends.push(latLonToLocal(e.lat, e.lon, anchor));
    }
  }
  if (!ends.length) return null;
  let nMin = Infinity, nMax = -Infinity, eMin = Infinity, eMax = -Infinity;
  for (const p of ends) { nMin = Math.min(nMin, p.n); nMax = Math.max(nMax, p.n); eMin = Math.min(eMin, p.e); eMax = Math.max(eMax, p.e); }
  // Pad by 420 m so approach lights and runway safety areas are included.
  const pad = 420;
  nMin -= pad; nMax += pad; eMin -= pad; eMax += pad;
  let widthM = eMax - eMin, heightM = nMax - nMin;
  // Make it a little more square to avoid extreme canvases.
  const maxDim = Math.max(widthM, heightM);
  const midE = (eMin + eMax) / 2, midN = (nMin + nMax) / 2;
  widthM = Math.max(widthM, maxDim * 0.62); heightM = Math.max(heightM, maxDim * 0.62);
  eMin = midE - widthM / 2; eMax = midE + widthM / 2; nMin = midN - heightM / 2; nMax = midN + heightM / 2;
  const maxPx = 2048;
  const scale = maxPx / Math.max(widthM, heightM);
  const W = Math.max(256, Math.round(widthM * scale)), H = Math.max(256, Math.round(heightM * scale));
  const canvas = document.createElement("canvas");
  canvas.width = W; canvas.height = H;
  const g = canvas.getContext("2d");
  g.clearRect(0, 0, W, H);
  const toX = (e) => (e - eMin) * scale;
  const toY = (n) => H - (n - nMin) * scale;

  for (const rwy of runways) {
    const le = rwy.le, he = rwy.he;
    if (!le || !he || le.lat == null || he.lat == null) continue;
    const A = latLonToLocal(le.lat, le.lon, anchor), B = latLonToLocal(he.lat, he.lon, anchor);
    const lengthM = Math.hypot(B.n - A.n, B.e - A.e);
    const widthMeters = Math.max(24, (rwy.widthFt || 45) * 0.3048);
    const surfaceStr = String(rwy.surface || "").toUpperCase();
    const isConcrete = surfaceStr.includes("CON") || surfaceStr.includes("PEM");
    const shoulderColor = "#70757b";
    const surfaceColor = isConcrete ? "#63676b" : surfaceStr.includes("GRS") || surfaceStr.includes("GRASS") || surfaceStr.includes("TURF") ? "#48603a" : "#33373c";
    const lineColor = "#f4f5f2";
    const lw = scale; // pixels per metre

    // Shoulder + asphalt as rotated rectangles.
    const drawStrip = (ctx, x0, x1, halfW, color) => { ctx.fillStyle = color; ctx.fillRect(x0, -halfW, x1 - x0, halfW * 2); };
    for (const dir of [1, -1]) {
      // Approach-frame: origin at this threshold, +x along landing direction.
      const start = dir === 1 ? A : B;
      const end = dir === 1 ? B : A;
      const sx = toX(start.e), sy = toY(start.n);
      const angle = Math.atan2(toY(end.n) - sy, toX(end.e) - sx);
      g.save();
      g.translate(sx, sy);
      g.rotate(angle);
      const L = lengthM * lw, hw = (widthMeters * lw) / 2;
      g.globalAlpha = dir === 1 ? 0.94 : 0.0; // body only once
      if (dir === 1) {
        drawStrip(g, 0, L, hw + 3.2 * lw, shoulderColor);
        drawStrip(g, 0, L, hw, surfaceColor);
        // Subtle asphalt wear along the center.
        if (!isConcrete && !surfaceColor.startsWith("#48")) {
          const grad = g.createLinearGradient(0, -hw, 0, hw);
          grad.addColorStop(0, "rgba(255,255,255,0)");
          grad.addColorStop(0.35, "rgba(0,0,0,0.20)");
          grad.addColorStop(0.65, "rgba(0,0,0,0.20)");
          grad.addColorStop(1, "rgba(255,255,255,0)");
          g.fillStyle = grad; g.fillRect(0, -hw, L, hw * 2);
        }
        // Edge lines.
        g.globalAlpha = 0.9; g.fillStyle = lineColor;
        g.fillRect(2 * lw, -hw + 1.3 * lw, Math.max(0, L - 4 * lw), 0.55 * lw);
        g.fillRect(2 * lw, hw - 1.3 * lw, Math.max(0, L - 4 * lw), 0.55 * lw);
      }
      g.globalAlpha = 0.94;
      const dispM = Math.min(lengthM * 0.35, (dir === 1 ? le.displacedFt ?? 0 : he.displacedFt ?? 0) * 0.3048);
      const disp = dispM * lw;
      // Threshold piano keys.
      g.fillStyle = lineColor;
      const keys = 8, usable = (hw - 1.6 * lw) * 2, keyW = usable / (keys * 2 - 1);
      for (let i = 0; i < keys; i++) {
        const y0 = -hw + 1.6 * lw + i * keyW * 2;
        g.fillRect(disp + 5 * lw, y0, 26 * lw, keyW);
      }
      // Displaced threshold arrow heads / chevrons before the threshold.
      if (dispM > 30) {
        g.strokeStyle = lineColor; g.lineWidth = 1.8 * lw; g.lineCap = "butt";
        for (let x = 10 * lw; x < disp - 8 * lw; x += 36 * lw) {
          for (const y of [-hw * 0.35, hw * 0.35]) {
            g.beginPath(); g.moveTo(x, y - 7 * lw); g.lineTo(x + 12 * lw, y); g.lineTo(x, y + 7 * lw); g.stroke();
          }
        }
      }
      // Centerline dashes (start after threshold).
      g.fillStyle = lineColor;
      for (let x = disp + 56 * lw; x < L - 52 * lw; x += 44 * lw) {
        g.fillRect(x, -0.45 * lw, Math.min(28 * lw, L - 52 * lw - x), 0.9 * lw);
      }
      // Aiming point blocks.
      const aimX = disp + Math.min(330 * lw, (L - disp) * 0.34);
      g.fillRect(aimX, -hw * 0.56, 46 * lw, 6.2 * lw);
      g.fillRect(aimX, hw * 0.56 - 6.2 * lw, 46 * lw, 6.2 * lw);
      // Touchdown zone bars.
      for (const [dd, halfLen] of [[150, 0], [230, 1], [310, 0]]) {
        void halfLen;
        const tx = disp + dd * lw + 28 * lw;
        if (tx > L * 0.45 || tx > aimX - 12 * lw) continue;
        for (const yy of [-hw * 0.30, hw * 0.30, -hw * 0.46, hw * 0.46]) {
          g.fillRect(tx, yy - 1.3 * lw, 22 * lw, 2.6 * lw);
        }
      }
      // Runway designator number (two digits, upright for the approaching pilot).
      const ident = String(dir === 1 ? le.ident : he.ident || "").trim();
      const digits = ident.replace(/[^0-9]/g, "").slice(0, 2);
      if (digits) {
        g.save();
        g.translate(disp + 74 * lw, 0);
        g.rotate(Math.PI / 2);
        g.fillStyle = lineColor;
        const fpx = Math.max(11, 23 * lw);
        g.font = `900 ${fpx}px "Barlow Condensed", "Arial Narrow", sans-serif`;
        g.textAlign = "center"; g.textBaseline = "middle";
        try { g.fillText(digits, 0, 0, hw * 1.75); } catch { g.fillText(digits, 0, 0); }
        g.restore();
      }
      g.restore();
    }
  }

  // Convert the local bounds to lat/lon for Cesium.
  const sw = localToLatLon(nMin, eMin, anchor);
  const ne = localToLatLon(nMax, eMax, anchor);
  return {
    dataUrl: canvas.toDataURL("image/png"),
    west: Math.min(sw.lon, ne.lon), east: Math.max(sw.lon, ne.lon),
    south: Math.min(sw.lat, ne.lat), north: Math.max(sw.lat, ne.lat),
    width: W, height: H,
  };
}

/**
 * Real airport lighting layout generated from runway geometry:
 * edge lights every 60 m, threshold bars, PAPI (4 boxes) and a 900 m approach lighting system.
 */
export function buildRunwayLights(airport) {
  const lights = [];
  for (const rwy of airport.runways || []) {
    const le = rwy.le, he = rwy.he;
    if (!le || !he || le.lat == null || he.lat == null) continue;
    const widthM = Math.max(30, (rwy.widthFt || 45) * 0.3048);
    const lengthM = (rwy.lengthFt || 8000) * 0.3048;
    const brg = le.heading ?? 0;
    // Edge lights along the physical runway from the le threshold toward he.
    const steps = Math.min(46, Math.max(6, Math.round(lengthM / 90)));
    for (let i = 0; i <= steps; i++) {
      const d = (i / steps) * lengthM;
      for (const side of [-1, 1]) {
        const p = offsetFrom(le.lat, le.lon, brg, widthM / 2 + 2.5, d, side);
        lights.push({ lat: p.lat, lon: p.lon, color: [1.0, 0.86, 0.55, 0.95], size: 2, kind: "edge" });
      }
    }
    // Threshold bars, approach lighting and PAPI for each landing direction.
    for (const end of [le, he]) {
      const hdg = end.heading ?? 0;
      // Green threshold lights across the width.
      for (let i = -4; i <= 4; i++) {
        const p = offsetFrom(end.lat, end.lon, hdg, widthM / 2 * (i / 4), 1.2, 0);
        lights.push({ lat: p.lat, lon: p.lon, color: [0.3, 1.0, 0.55, 1], size: 3, kind: "threshold" });
      }
      // 900 m approach lighting centerline + crossbars.
      for (let d = 30; d <= 900; d += 60) {
        const p = offsetFrom(end.lat, end.lon, hdg, 0, -d, 0);
        lights.push({ lat: p.lat, lon: p.lon, color: [1, 0.95, 0.85, 0.9], size: 1.8, kind: "approach" });
      }
      for (const barD of [300, 600]) {
        for (let k = -3; k <= 3; k++) {
          if (k === 0) continue;
          const p = offsetFrom(end.lat, end.lon, hdg, k * 6, -barD, 0);
          lights.push({ lat: p.lat, lon: p.lon, color: [1, 0.95, 0.85, 0.9], size: 1.8, kind: "approach" });
        }
      }
      // PAPI four-box unit, 300 m past threshold, left of the runway.
      for (let i = 0; i < 4; i++) {
        const p = offsetFrom(end.lat, end.lon, hdg, -(widthM / 2 + 15), 300 + i * 9, 0);
        const isWhite = i < 2;
        lights.push({ lat: p.lat, lon: p.lon, color: isWhite ? [1, 1, 1, 1] : [1, 0.2, 0.15, 1], size: 3.2, kind: "papi" });
      }
    }
  }
  return lights;
}

/** Offset in runway frame: along distance along heading from threshold, lateral to the right. */
function offsetFrom(lat, lon, headingDeg, lateralM, alongM, extraLateralM = 0) {
  const dir = destinationPoint(lat, lon, headingDeg, alongM);
  return destinationPoint(dir.lat, dir.lon, headingDeg + 90, lateralM + extraLateralM);
}

export { hexToRgbCanvas };
