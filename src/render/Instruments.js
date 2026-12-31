/**
 * Cockpit glass displays rendered on HTML canvas: PFD, ND and ECAM/EICAS.
 * Drawn at logical width 420 so they stay crisp at any size on iPhone and desktop.
 */
import { wrap360, wrap180 } from "../sim/geo.js";
import { atmosphere } from "../sim/math.js";

const C = {
  bg: "#060b12", panel: "rgba(5,10,16,0.86)", panel2: "rgba(12,20,30,0.82)",
  white: "#f2f7fc", dim: "#8da2b8", faint: "#4d6278", line: "#c8d8e8",
  green: "#46f59e", cyan: "#3fd4ff", magenta: "#ff58dc", amber: "#ffb23e", red: "#ff4b4b",
  yellow: "#ffe35a", sky: "#2477c9", skyTop: "#0f4f96", ground: "#8a5a2b", groundBot: "#4c3016",
};
const FONT = '"Inter", system-ui, sans-serif';
const MONO = '"JetBrains Mono", ui-monospace, monospace';
const COND = '"Barlow Condensed", "Arial Narrow", sans-serif';

function rr(c, x, y, w, h, r) {
  const rad = Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2);
  c.beginPath();
  c.moveTo(x + rad, y); c.lineTo(x + w - rad, y); c.quadraticCurveTo(x + w, y, x + w, y + rad);
  c.lineTo(x + w, y + h - rad); c.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  c.lineTo(x + rad, y + h); c.quadraticCurveTo(x, y + h, x, y + h - rad);
  c.lineTo(x, y + rad); c.quadraticCurveTo(x, y, x + rad, y); c.closePath();
}
function txt(c, s, x, y, size, color = C.white, weight = 600, align = "center", font = FONT, baseline = "middle") {
  c.fillStyle = color; c.font = `${weight} ${size}px ${font}`; c.textAlign = align; c.textBaseline = baseline;
  c.fillText(s, x, y);
}
function panel(c, x, y, w, h, r = 4, stroke = "rgba(160,190,220,0.22)") {
  rr(c, x, y, w, h, r); c.fillStyle = C.panel; c.fill();
  if (stroke) { c.strokeStyle = stroke; c.lineWidth = 1; c.stroke(); }
}
function clipRound(c, x, y, w, h, r) { rr(c, x, y, w, h, r); c.clip(); }

/* ============================== PFD ============================== */
function drawPFD(c, W, H, tl, ctx) {
  const h = (H / W) * 420;
  const fma = ctx.fma || {};
  const ac = ctx.aircraft || {};
  const t = ctx.time || 0;
  const cx = 210, cy = Math.min(204, h * 0.47), R = 100;
  c.fillStyle = C.bg; c.fillRect(0, 0, 420, h);

  // ---------- FMA strip ----------
  panel(c, 6, 5, 408, 24, 3);
  c.strokeStyle = "rgba(160,190,220,0.2)"; c.beginPath();
  for (const x of [88, 168, 248, 330]) { c.moveTo(x, 6); c.lineTo(x, 28); } c.stroke();
  const spdLabel = fma.aThr ? (ctx.ap?.speedMode === "MACH" ? `MACH ${ctx.ap.mcp.mach.toFixed(2)}` : `SPD ${ctx.ap?.mcp.speedKt ?? ""}`) : "MAN";
  txt(c, spdLabel, 47, 18, 12, fma.aThr ? C.green : C.white, 700, "center", MONO);
  const latLabel = fma.appArmed && !fma.locCaptured ? "LOC*" : fma.locCaptured ? "LOC" : fma.lateral || "HDG";
  txt(c, latLabel, 128, 18, 12, fma.appArmed && !fma.locCaptured ? C.white : C.green, 700, "center", MONO);
  const vtLabel = fma.appArmed && !fma.gsCaptured && !fma.flare ? "G/S*" : fma.flare ? "FLARE" : fma.verticalMode === "GS" ? "G/S" : fma.vertical || "ALT";
  txt(c, vtLabel, 208, 18, 12, fma.appArmed && !fma.gsCaptured && !fma.flare ? C.white : C.green, 700, "center", MONO);
  txt(c, fma.autoland ? "LAND" : fma.apOn ? "AP1" : "AP OFF", 289, 18, 12, fma.apOn ? C.green : C.dim, 700, "center", MONO);
  txt(c, fma.retard ? "RETARD" : fma.aThr ? "A/THR" : "FD", 368, 18, 12, fma.retard ? C.amber : fma.aThr ? C.green : C.dim, 700, "center", MONO);

  // ---------- Attitude indicator ----------
  c.save();
  c.beginPath(); c.arc(cx, cy, R, 0, Math.PI * 2); c.clip();
  c.fillStyle = "#04101c"; c.fillRect(cx - R, cy - R, R * 2, R * 2);
  c.save();
  c.translate(cx, cy);
  c.rotate(-(tl.rollDeg || 0) * Math.PI / 180);
  const ppd = 2.7;
  c.translate(0, (tl.pitchDeg || 0) * ppd);
  const sky = c.createLinearGradient(0, -160, 0, 0);
  sky.addColorStop(0, C.skyTop); sky.addColorStop(1, C.sky);
  c.fillStyle = sky; c.fillRect(-260, -520, 520, 520);
  const gnd = c.createLinearGradient(0, 0, 0, 130);
  gnd.addColorStop(0, C.ground); gnd.addColorStop(1, C.groundBot);
  c.fillStyle = gnd; c.fillRect(-260, 0, 520, 520);
  // horizon
  c.strokeStyle = C.white; c.lineWidth = 1.6; c.beginPath(); c.moveTo(-260, 0); c.lineTo(260, 0); c.stroke();
  // pitch ladder
  c.lineWidth = 1.2; c.strokeStyle = "rgba(255,255,255,0.92)"; c.fillStyle = "rgba(255,255,255,0.92)";
  c.font = `600 8px ${FONT}`; c.textAlign = "center"; c.textBaseline = "middle";
  for (let d = -30; d <= 30; d += 5) {
    if (d === 0) continue;
    const y = -d * ppd;
    const half = Math.abs(d) >= 10 ? 34 : 22;
    if (d > 0) {
      c.beginPath(); c.moveTo(-half, y); c.lineTo(-12, y); c.moveTo(12, y); c.lineTo(half, y); c.stroke();
      c.fillText(String(d), -half - 9, y); c.fillText(String(d), half + 9, y);
    } else {
      // dashed below horizon
      for (const [a, b] of [[-half, -22], [-14, -4], [4, 14], [22, half]]) { c.beginPath(); c.moveTo(a, y); c.lineTo(b, y); c.stroke(); }
      c.fillText(String(-d), -half - 9, y); c.fillText(String(-d), half + 9, y);
    }
  }
  c.restore();
  c.restore();

  // Outer bezel
  c.strokeStyle = "rgba(170,200,230,0.35)"; c.lineWidth = 1.5; c.beginPath(); c.arc(cx, cy, R, 0, Math.PI * 2); c.stroke();

  // Roll scale (rotates with bank) + fixed pointer.
  c.save(); c.translate(cx, cy); c.rotate(-(tl.rollDeg || 0) * Math.PI / 180);
  for (const a of [-60, -45, -30, -20, -10, 0, 10, 20, 30, 45, 60]) {
    const rad = (a - 90) * Math.PI / 180;
    const len = (a % 30 === 0 || a === 0) ? 7 : 4;
    c.strokeStyle = C.white; c.lineWidth = a === 0 ? 2 : 1.4;
    c.beginPath(); c.moveTo(Math.cos(rad) * (R + 2), Math.sin(rad) * (R + 2)); c.lineTo(Math.cos(rad) * (R + 2 + len), Math.sin(rad) * (R + 2 + len)); c.stroke();
  }
  c.restore();
  c.fillStyle = C.yellow; c.beginPath(); c.moveTo(cx, cy - R + 1); c.lineTo(cx - 6, cy - R - 8); c.lineTo(cx + 6, cy - R - 8); c.closePath(); c.fill();
  // Sky pointer for slip/skid (approximate with lateral load factor).
  const slip = Math.max(-10, Math.min(10, ((tl.gLoad || 1) - 1) * Math.cos((tl.rollDeg || 0) * Math.PI / 180) * 40));
  c.fillStyle = C.yellow; c.beginPath(); c.arc(cx + slip, cy - R + 10, 3.2, 0, Math.PI * 2); c.fill();

  // Fixed aircraft symbol.
  c.strokeStyle = C.yellow; c.lineWidth = 3; c.lineCap = "round";
  c.beginPath();
  c.moveTo(cx - 66, cy); c.lineTo(cx - 22, cy); c.lineTo(cx - 16, cy + 8);
  c.moveTo(cx + 66, cy); c.lineTo(cx + 22, cy); c.lineTo(cx + 16, cy + 8);
  c.stroke();
  c.fillStyle = C.yellow; c.beginPath(); c.arc(cx, cy, 3.2, 0, Math.PI * 2); c.fill();
  c.lineWidth = 1.5; c.beginPath(); c.moveTo(cx - 3, cy + 8); c.lineTo(cx + 3, cy + 8); c.stroke();

  // Flight director bars.
  const apCmd = ctx.apCmd;
  if ((ctx.ap && (ctx.ap.apOn || ctx.ap.appArmed || ctx.ap.flareMode)) && apCmd) {
    const dx = cx + Math.max(-42, Math.min(42, (apCmd.roll || 0) * 42));
    const dy = cy + Math.max(-42, Math.min(42, -(apCmd.pitch || 0) * 65));
    c.strokeStyle = C.green; c.lineWidth = 2; c.beginPath();
    c.moveTo(dx, cy - 46); c.lineTo(dx, cy - 10); c.moveTo(dx, cy + 10); c.lineTo(dx, cy + 46);
    c.moveTo(cx - 46, dy); c.lineTo(cx - 10, dy); c.moveTo(cx + 10, dy); c.lineTo(cx + 46, dy);
    c.stroke();
  }

  // ---------- Speed tape ----------
  const pxKt = 2.35;
  const sx = 8, sw = 64, st = cy - R, sh = R * 2;
  panel(c, sx, st, sw, sh, 3, null);
  c.save(); rr(c, sx, st, sw, sh, 3); c.clip();
  const stallKt = ac.vSpeeds ? ac.vSpeeds.vsClean * 1.06 : 120;
  const vmo = ac.vSpeeds?.vmo || 330;
  const ias = tl.iasKt || 0;
  for (let v = Math.floor((ias - 50) / 10) * 10; v <= ias + 50; v += 10) {
    if (v < 0) continue;
    const y = cy - (v - ias) * pxKt;
    const major = v % 20 === 0;
    c.strokeStyle = C.line; c.lineWidth = 1.2;
    c.beginPath(); c.moveTo(sx + sw - (major ? 11 : 6), y); c.lineTo(sx + sw, y); c.stroke();
    if (major) txt(c, String(v), sx + sw - 14, y, 10.5, C.white, 600, "right", MONO);
  }
  // V-speed bugs on ground (V1 green, VR cyan, V2 magenta-ish)
  if (tl.onGround && ac.vSpeeds) {
    const vs = [[ac.vSpeeds.v1, C.green, "V1"], [ac.vSpeeds.vr, C.cyan, "VR"], [ac.vSpeeds.v2, C.magenta, "V2"]];
    for (const [v, col, lab] of vs) {
      const y = cy - (v - ias) * pxKt;
      if (y > st + 4 && y < st + sh - 4) {
        c.strokeStyle = col; c.lineWidth = 2; c.beginPath(); c.moveTo(sx + 1, y); c.lineTo(sx + 14, y); c.stroke();
        txt(c, lab, sx + 24, y, 9, col, 700, "left", FONT);
      }
    }
  }
  // Flap VFE bug (amber) when flaps extended.
  const flapCfg = ac.flapSettings?.find((f) => f.label === tl.flapLabel);
  if (flapCfg && flapCfg.vfe) {
    const y = cy - (flapCfg.vfe - ias) * pxKt;
    if (y > st && y < st + sh) { c.strokeStyle = C.amber; c.lineWidth = 2; c.beginPath(); c.moveTo(sx, y); c.lineTo(sx + 12, y); c.stroke(); }
  }
  // Stall / overspeed bands.
  const yStall = cy - (stallKt - ias) * pxKt;
  if (yStall < st + sh) { c.fillStyle = "rgba(255,60,60,0.75)"; c.fillRect(sx, yStall, 6, st + sh - yStall); }
  const yOvers = cy - (vmo - ias) * pxKt;
  if (yOvers > st) {
    c.fillStyle = C.red; c.fillRect(sx, st, 6, Math.max(0, yOvers - st));
    c.fillStyle = "#111"; for (let y = st; y < yOvers; y += 8) c.fillRect(sx, y, 6, 2);
  }
  // Target speed bug.
  if (fma.aThr && ctx.ap) {
    const bv = ctx.ap.speedMode === "MACH" ? null : ctx.ap.mcp.speedKt;
    if (bv != null) {
      const y = cy - (bv - ias) * pxKt;
      if (y > st + 4 && y < st + sh - 4) { c.strokeStyle = C.cyan; c.lineWidth = 2; c.beginPath(); c.moveTo(sx + sw - 14, y); c.lineTo(sx + sw, y); c.stroke(); }
    }
  }
  c.restore();
  // Speed readout
  c.fillStyle = "#05090f"; rr(c, sx + sw - 10, cy - 13, 38, 26, 3); c.fill(); c.strokeStyle = C.white; c.lineWidth = 1.5; c.stroke();
  txt(c, String(Math.round(ias)), sx + sw + 9, cy + 1, 17, C.white, 700, "center", MONO);
  txt(c, "IAS kt", sx + 30, st + 10, 8.5, C.dim, 600, "center");
  if (tl.mach > 0.35) txt(c, `M${tl.mach.toFixed(3).slice(1)}`, sx + 30, cy + 22, 10, C.green, 600, "center", MONO);
  txt(c, "GS " + Math.round(tl.gsKt || 0), sx + 30, st + sh - 9, 9, C.cyan, 600, "center", MONO);

  // ---------- Altitude tape ----------
  const aw = 62, ax = 420 - 12 - aw - 20, at = cy - R, ah = R * 2;
  panel(c, ax, at, aw, ah, 3, null);
  const pxFt = 0.085;
  c.save(); rr(c, ax, at, aw, ah, 3); c.clip();
  const alt = tl.altFt || 0;
  for (let v = Math.floor((alt - 1200) / 100) * 100; v <= alt + 1200; v += 100) {
    const y = cy - (v - alt) * pxFt;
    if (y < at - 2 || y > at + ah + 2) continue;
    const major = v % 500 === 0;
    c.strokeStyle = C.line; c.lineWidth = 1.2;
    c.beginPath(); c.moveTo(ax, y); c.lineTo(ax + (major ? 11 : 6), y); c.stroke();
    if (major) txt(c, String(Math.round(v / 100) * 100), ax + 14, y, 10, C.white, 600, "left", MONO);
  }
  // Target altitude bug (cyan).
  if (ctx.ap?.mcp?.altFt != null) {
    const y = cy - (ctx.ap.mcp.altFt - alt) * pxFt;
    if (y > at + 4 && y < at + ah - 4) {
      c.fillStyle = C.cyan; c.beginPath(); c.moveTo(ax + 1, y); c.lineTo(ax + 8, y - 4); c.lineTo(ax + 8, y + 4); c.closePath(); c.fill();
    }
  }
  c.restore();
  // Altitude readout
  c.fillStyle = "#05090f"; rr(c, ax - 8, cy - 14, aw + 10, 28, 3); c.fill(); c.strokeStyle = C.white; c.lineWidth = 1.5; c.stroke();
  txt(c, String(Math.round(alt / 10) * 10), ax + aw / 2 - 2, cy + 1, 16.5, C.white, 700, "center", MONO);
  txt(c, "ALT ft", ax + aw / 2, at + 10, 8.5, C.dim, 600, "center");
  txt(c, `QNH ${Math.round(ctx.qnh ?? 1013)}`, ax + aw / 2, at + ah - 8, 8.5, C.dim, 600, "center", MONO);
  if (ctx.ap?.mcp?.altFt != null) txt(c, `SET ${ctx.ap.mcp.altFt}`, ax + aw / 2, cy + 21, 9, C.cyan, 600, "center", MONO);

  // VS gauge
  const vs = tl.vsFpm || 0;
  const vx = 408, vy = cy, vh = R * 1.45;
  c.strokeStyle = "rgba(160,190,220,0.3)"; c.lineWidth = 1; c.beginPath(); c.moveTo(vx, vy - vh); c.lineTo(vx, vy + vh); c.stroke();
  for (const mark of [-2000, -1000, -500, 0, 500, 1000, 2000]) {
    const y = vy - (mark / 2000) * vh;
    c.strokeStyle = C.line; c.beginPath(); c.moveTo(vx - (mark === 0 ? 7 : 4), y); c.lineTo(vx, y); c.stroke();
  }
  const vsY = vy - Math.max(-1, Math.min(1, vs / 2200)) * vh;
  c.fillStyle = vs >= 0 ? C.green : C.amber; c.beginPath(); c.moveTo(vx - 8, vsY); c.lineTo(vx - 1, vsY - 3.5); c.lineTo(vx - 1, vsY + 3.5); c.closePath(); c.fill();
  txt(c, `${vs >= 0 ? "+" : ""}${Math.round(vs)}`, 392, cy + R + 12, 10, vs >= 0 ? C.green : C.amber, 700, "right", MONO);
  txt(c, "VS fpm", 392, cy + R + 23, 8, C.dim, 600, "right");

  // ---------- Heading tape ----------
  const hy = h - 64, hh = 32, hx = 86, hw = 248;
  panel(c, hx, hy, hw, hh + 12, 3, null);
  c.save(); rr(c, hx, hy, hw, hh, 3); c.clip();
  const hdg = wrap360(tl.headingDeg || 0);
  const pxDeg = 2.6;
  for (let d = Math.floor((hdg - 48) / 5) * 5; d <= hdg + 48; d += 5) {
    const x = hx + hw / 2 + (d - hdg) * pxDeg;
    const wd = wrap360(d);
    const major = Math.round(wd) % 10 === 0;
    c.strokeStyle = C.line; c.lineWidth = 1.2; c.beginPath(); c.moveTo(x, hy + (major ? 10 : 5)); c.lineTo(x, hy); c.stroke();
    if (major) {
      const rd = Math.round(wd / 10) % 36;
      const label = rd === 0 ? "N" : rd === 9 ? "E" : rd === 18 ? "S" : rd === 27 ? "W" : String(rd * 10).padStart(2, "0");
      txt(c, label, x, hy + 21, 10, C.white, 600, "center", MONO);
    }
  }
  // Heading bug
  if (ctx.ap?.mcp?.hdgDeg != null) {
    let diff = wrap180(ctx.ap.mcp.hdgDeg - hdg);
    const x = hx + hw / 2 + diff * pxDeg;
    if (x > hx + 2 && x < hx + hw - 2) { c.fillStyle = C.cyan; c.beginPath(); c.moveTo(x, hy + 2); c.lineTo(x - 5, hy + 9); c.lineTo(x + 5, hy + 9); c.closePath(); c.fill(); }
  }
  c.restore();
  c.fillStyle = C.yellow; c.beginPath(); c.moveTo(hx + hw / 2, hy + 2); c.lineTo(hx + hw / 2 - 4, hy - 4); c.lineTo(hx + hw / 2 + 4, hy - 4); c.closePath(); c.fill();
  c.fillStyle = "#05090f"; rr(c, hx + hw / 2 - 25, hy + 30, 50, 16, 3); c.fill(); c.strokeStyle = C.white; c.lineWidth = 1.2; c.stroke();
  txt(c, String(Math.round(hdg)).padStart(3, "0") + "°", hx + hw / 2, hy + 38.5, 11.5, C.white, 700, "center", MONO);
  txt(c, ctx.ap ? "HDG" : "TRK", hx + 22, hy + 38, 8, C.dim, 600, "left");
  txt(c, ctx.runway ? `RWY ${ctx.runway.endIdent || ""}` : "", hx + hw - 16, hy + 38, 8, C.dim, 600, "right");

  // ---------- ILS deviation scales ----------
  if (fma.appArmed || fma.locCaptured || (ctx.ils && tl.aglFt < 4000)) {
    // Localizer scale under attitude
    const ly = cy + R + 15, lx = cx;
    c.strokeStyle = "rgba(255,120,230,0.6)"; c.lineWidth = 1; c.beginPath(); c.moveTo(lx - 36, ly); c.lineTo(lx + 36, ly); c.stroke();
    for (let i = -2; i <= 2; i++) { c.beginPath(); c.arc(lx + i * 14, ly, 1.6, 0, Math.PI * 2); c.fillStyle = C.magenta; if (i !== 0) c.fill(); }
    const cross = tl.coords?.cross ?? 0;
    const locX = lx + Math.max(-2.4, Math.min(2.4, -cross / 32)) * 14;
    c.fillStyle = C.magenta; c.beginPath(); c.moveTo(locX, ly - 5); c.lineTo(locX + 5, ly); c.lineTo(locX, ly + 5); c.lineTo(locX - 5, ly); c.closePath(); c.fill();
    // Glideslope scale right of attitude
    const gx = cx + R + 18, gy = cy;
    c.strokeStyle = "rgba(255,120,230,0.6)"; c.beginPath(); c.moveTo(gx, gy - 34); c.lineTo(gx, gy + 34); c.stroke();
    for (let i = -2; i <= 2; i++) { if (i !== 0) { c.beginPath(); c.arc(gx, gy + i * 14, 1.6, 0, Math.PI * 2); c.fillStyle = C.magenta; c.fill(); } }
    const slopeFt = Math.max(0, tl.coords?.dme || 0) * Math.tan(3 * Math.PI / 180) * 3.28084;
    const gsErr = tl.aglFt < 500 ? 0 : (tl.altFt - ((ctx.runwayElevFt || 0) + slopeFt + 50));
    const gsY = gy + Math.max(-2.4, Math.min(2.4, gsErr / 34)) * 14;
    c.fillStyle = C.magenta; c.beginPath(); c.moveTo(gx, gsY - 5); c.lineTo(gx + 5, gsY); c.lineTo(gx, gsY + 5); c.lineTo(gx - 5, gsY); c.closePath(); c.fill();
    txt(c, `ILS ${ctx.ils?.frequency?.toFixed(2) || "110.30"}`, 14, cy + R + 15, 8.5, C.magenta, 700, "left", MONO);
    txt(c, `CRS ${String(Math.round(ctx.runway?.headingDeg ?? 0)).padStart(3, "0")}°`, 14, cy + R + 26, 8.5, C.magenta, 700, "left", MONO);
  }

  // ---------- Warnings / flags ----------
  const flash = Math.floor(t * 3.5) % 2 === 0;
  if (tl.stallWarning && flash) {
    c.fillStyle = "rgba(180,16,16,0.92)"; rr(c, cx - 64, cy - R - 2, 128, 26, 4); c.fill();
    txt(c, "STALL", cx, cy - R + 11, 17, "#fff", 800, "center", COND);
  } else if (tl.overspeedWarning && flash) {
    c.fillStyle = "rgba(180,30,20,0.92)"; rr(c, cx - 62, cy - R - 2, 124, 24, 4); c.fill();
    txt(c, "OVERSPEED", cx, cy - R + 10, 14, "#fff", 800, "center", COND);
  } else if (tl.vfeWarning) {
    c.fillStyle = "rgba(170,100,10,0.92)"; rr(c, cx - 50, cy - R - 2, 100, 22, 4); c.fill();
    txt(c, "FLAP VFE", cx, cy - R + 9, 13, "#fff", 800, "center", COND);
  }
  if (tl.stallWarning && flash) { c.strokeStyle = C.red; c.lineWidth = 3; c.beginPath(); c.arc(cx, cy, R + 2, 0, Math.PI * 2); c.stroke(); }
  if (ctx.gpwsPullUp && flash) {
    c.fillStyle = "rgba(190,20,20,0.95)"; rr(c, cx - 58, cy - 14, 116, 28, 4); c.fill();
    txt(c, "PULL UP", cx, cy + 1, 18, "#fff", 800, "center", COND);
  }
  // Bottom strip
  const by = h - 8;
  txt(c, `AGL ${Math.round(tl.aglFt || 0)} ft`, 12, by, 8.5, C.dim, 600, "left", MONO);
  txt(c, `G ${((tl.gLoad || 1)).toFixed(2)}`, 150, by, 8.5, C.dim, 600, "center", MONO);
  txt(c, `AoA ${(tl.aoaDeg || 0).toFixed(1)}°`, 286, by, 8.5, C.dim, 600, "center", MONO);
  const wtxt = ctx.weather ? `${String(Math.round(ctx.weather.windDirDeg || 0)).padStart(3, "0")}/${Math.round(ctx.weather.windSpeedKt || 0)}` : "";
  txt(c, wtxt ? `WIND ${wtxt}` : "", 408, by, 8.5, C.dim, 600, "right", MONO);
}

/* ============================== ND ============================== */
function project(eastNm, northNm, hdgDeg) {
  const h = (hdgDeg * Math.PI) / 180;
  return { x: eastNm * Math.cos(h) - northNm * Math.sin(h), yUp: eastNm * Math.sin(h) + northNm * Math.cos(h) };
}

function drawND(c, W, H, tl, ctx) {
  const h = (H / W) * 420;
  c.fillStyle = C.bg; c.fillRect(0, 0, 420, h);
  const cx = 210, cy = Math.min(222, h * 0.53), R = 152;
  const hdg = wrap360(tl.headingDeg || 0);
  const rangeNm = ctx.ndRange || 40;
  const pxPerNm = R / rangeNm;
  const ac = ctx.aircraft;

  // subtle radar grid background
  const bg = c.createRadialGradient(cx, cy, 10, cx, cy, R + 10);
  bg.addColorStop(0, "#0d1824"); bg.addColorStop(1, "#060b12");
  c.fillStyle = bg; c.beginPath(); c.arc(cx, cy, R, 0, Math.PI * 2); c.fill();

  // Weather radar tint (rain cells around the airport)
  const wx = ctx.weather;
  if (wx && wx.precip > 0.12) {
    c.save(); c.beginPath(); c.arc(cx, cy, R, 0, Math.PI * 2); c.clip();
    const seed = Math.abs(Math.sin((ctx.airport?.lat || 0) * 12.9 + (ctx.airport?.lon || 0) * 78.2) * 1000);
    for (let i = 0; i < 5; i++) {
      const s = Math.sin(seed + i * 2.7);
      const px = cx + s * R * 0.55, py = cy + Math.cos(seed * 1.3 + i * 1.9) * R * 0.5;
      const rad = (10 + (i % 3) * 7) * (0.6 + wx.precip * 0.6);
      const gr = c.createRadialGradient(px, py, 1, px, py, rad);
      gr.addColorStop(0, wx.precip > 0.6 ? "rgba(255,70,50,0.34)" : "rgba(255,210,60,0.3)");
      gr.addColorStop(0.6, "rgba(60,220,110,0.24)");
      gr.addColorStop(1, "rgba(40,180,90,0)");
      c.fillStyle = gr; c.beginPath(); c.arc(px, py, rad, 0, Math.PI * 2); c.fill();
    }
    c.restore();
  }

  // Range rings
  c.save(); c.beginPath(); c.arc(cx, cy, R, 0, Math.PI * 2); c.clip();
  for (const f of [0.25, 0.5, 0.75]) {
    c.strokeStyle = "rgba(130,170,210,0.2)"; c.lineWidth = 1;
    c.beginPath(); c.arc(cx, cy, R * f, 0, Math.PI * 2); c.stroke();
  }
  c.beginPath(); c.moveTo(cx - R, cy); c.lineTo(cx + R, cy); c.moveTo(cx, cy - R); c.lineTo(cx, cy + R);
  c.strokeStyle = "rgba(130,170,210,0.1)"; c.stroke();

  // Nearby airports + runways.
  const here = ctx.airport;
  for (const apt of ctx.nearbyAirports || []) {
    const dn = (apt.lat - tl.lat) * 60, de = (apt.lon - tl.lon) * 60 * Math.cos((tl.lat * Math.PI) / 180);
    const dist = Math.hypot(dn, de);
    if (dist > rangeNm * 1.05) continue;
    const p = project(de, dn, hdg);
    const x = cx + p.x * pxPerNm, y = cy - p.yUp * pxPerNm;
    const isActive = here && apt.icao === here.icao;
    // runway layout
    for (const rwy of apt.runways || []) {
      const lenNm = rwy.lengthFt / 6076.12;
      for (const [k, opp] of [["le", "he"], ["he", "le"]]) {
        const e = rwy[k], o = rwy[opp];
        if (!e || !o) continue;
        if (!isActive && lenNm < 0.9) continue;
        const rn = (o.lat - tl.lat) * 60, re = (o.lon - tl.lon) * 60 * Math.cos((tl.lat * Math.PI) / 180);
        const pp = project(re, rn, hdg);
        c.strokeStyle = isActive ? "#e8f3ff" : "rgba(160,190,220,0.55)";
        c.lineWidth = isActive ? 2.6 : 1.3;
        c.beginPath(); c.moveTo(x, y); c.lineTo(cx + pp.x * pxPerNm, cy - pp.yUp * pxPerNm); c.stroke();
      }
    }
    if (dist < rangeNm * 0.95) {
      c.fillStyle = isActive ? C.cyan : "rgba(150,190,225,0.8)";
      c.beginPath(); c.arc(x, y, isActive ? 3 : 2, 0, Math.PI * 2); c.fill();
      txt(c, apt.icao, x + 5, y - 5, isActive ? 9.5 : 8, isActive ? C.cyan : "rgba(170,200,230,0.85)", 700, "left", MONO);
    }
  }

  // Active airport runway highlight + extended centerline when on approach.
  const r = ctx.runway;
  if (r && here) {
    const p = project((here.lon - tl.lon) * 60 * Math.cos(tl.lat * Math.PI / 180), (here.lat - tl.lat) * 60, hdg);
    const ax = cx + p.x * pxPerNm, ay = cy - p.yUp * pxPerNm;
    // Extended runway centerline (magenta) toward threshold.
    const thLat = r.threshold?.lat, thLon = r.threshold?.lon;
    if (thLat != null) {
      const extNm = 14;
      const back = { lat: thLat - Math.cos(r.headingDeg * Math.PI / 180) * (extNm / 60), lon: thLon - Math.sin(r.headingDeg * Math.PI / 180) * (extNm / 60) / Math.cos(thLat * Math.PI / 180) };
      const P = (lat, lon) => {
        const pp = project((lon - tl.lon) * 60 * Math.cos(tl.lat * Math.PI / 180), (lat - tl.lat) * 60, hdg);
        return [cx + pp.x * pxPerNm, cy - pp.yUp * pxPerNm];
      };
      const [x1, y1] = P(back.lat, back.lon), [x2, y2] = P(thLat, thLon);
      c.save(); c.strokeStyle = C.magenta; c.lineWidth = 1.4; c.setLineDash([5, 4]);
      c.beginPath(); c.moveTo(x1, y1); c.lineTo(x2, y2); c.stroke(); c.setLineDash([]); c.restore();
      // Runway itself
      const lenNm = (r.length || 2500) / 1852;
      const endPt = { lat: thLat + Math.cos(r.headingDeg * Math.PI / 180) * (lenNm / 60), lon: thLon + Math.sin(r.headingDeg * Math.PI / 180) * (lenNm / 60) / Math.cos(thLat * Math.PI / 180) };
      const [x3, y3] = P(endPt.lat, endPt.lon);
      c.strokeStyle = "#ffffff"; c.lineWidth = 3.2; c.beginPath(); c.moveTo(x2, y2); c.lineTo(x3, y3); c.stroke();
    }
    void ax; void ay;
  }

  // Route + waypoints.
  const route = ctx.route || [];
  if (route.length >= 1) {
    c.save();
    let prev = null;
    for (let i = 0; i < route.length; i++) {
      const wp = route[i];
      const dn = (wp.lat - tl.lat) * 60, de = (wp.lon - tl.lon) * 60 * Math.cos((tl.lat * Math.PI) / 180);
      let p = project(de, dn, hdg);
      // Clip far waypoints to the edge of the compass.
      let X = cx + p.x * pxPerNm, Y = cy - p.yUp * pxPerNm;
      const dd = Math.hypot(X - cx, Y - cy);
      const inside = dd <= R - 4;
      if (!inside) { const k = (R - 4) / dd; X = cx + (X - cx) * k; Y = cy + (Y - cy) * k; }
      if (prev) {
        c.strokeStyle = i <= (ctx.activeWaypoint ?? 0) + 1 ? "rgba(255,88,220,0.9)" : C.cyan;
        c.lineWidth = 1.8; c.beginPath(); c.moveTo(prev[0], prev[1]); c.lineTo(X, Y); c.stroke();
      }
      if (inside) {
        c.fillStyle = C.cyan; c.strokeStyle = C.cyan; c.lineWidth = 1.4;
        c.beginPath(); c.moveTo(X, Y - 4); c.lineTo(X + 4, Y); c.lineTo(X, Y + 4); c.lineTo(X - 4, Y); c.closePath(); c.fill();
        if (wp.name) txt(c, wp.name, X + 7, Y - 6, 8.5, C.white, 600, "left", MONO);
      }
      prev = [X, Y];
    }
    c.restore();
  }

  // Traffic targets.
  for (const tr of ctx.traffic || []) {
    const dn = (tr.lat - tl.lat) * 60, de = (tr.lon - tl.lon) * 60 * Math.cos((tl.lat * Math.PI) / 180);
    if (Math.hypot(dn, de) > rangeNm) continue;
    const p = project(de, dn, hdg);
    const x = cx + p.x * pxPerNm, y = cy - p.yUp * pxPerNm;
    const altDiff = Math.round(((tr.altM || 0) - (tl.altM || 0)) * 3.28084 / 100);
    c.fillStyle = "rgba(255,220,100,0.95)";
    c.beginPath(); c.arc(x, y, 2.6, 0, Math.PI * 2); c.fill();
    txt(c, `${altDiff >= 0 ? "+" : ""}${altDiff}`, x + 5, y + 4, 7.5, "rgba(230,235,240,0.85)", 500, "left", MONO);
  }
  c.restore();

  // Compass rose ticks (heading up).
  c.save(); c.beginPath(); c.arc(cx, cy, R + 9, 0, Math.PI * 2); c.strokeStyle = "rgba(160,190,220,0.35)"; c.lineWidth = 1.2; c.stroke();
  for (let d = Math.floor((hdg - 72) / 5) * 5; d <= hdg + 72; d += 5) {
    const wd = wrap360(d);
    const rel = ((wd - hdg) * Math.PI) / 180;
    const major = Math.abs(wd % 10) < 0.01;
    const r0 = R + 9, r1 = R + (major ? 16 : 12);
    const sx = Math.sin(rel), sy = -Math.cos(rel);
    if (sy > -0.2) continue;
    c.strokeStyle = major ? C.white : "rgba(160,190,220,0.7)"; c.lineWidth = major ? 1.6 : 1;
    c.beginPath(); c.moveTo(cx + sx * r0, cy + sy * r0); c.lineTo(cx + sx * r1, cy + sy * r1); c.stroke();
    if (Math.abs(wd % 30) < 0.01 || Math.abs(wd % 90) < 0.01) {
      const card = Math.abs(wd % 90) < 0.01 ? ["N", "E", "S", "W"][Math.round(wd / 90) % 4] : String(Math.round(wd));
      txt(c, card, cx + sx * (r1 + 12), cy + sy * (r1 + 12), Math.abs(wd % 90) < 0.01 ? 12 : 9.5, Math.abs(wd % 90) < 0.01 ? C.cyan : C.dim, 700, "center", MONO);
    }
  }
  c.restore();

  // Own-ship symbol.
  c.strokeStyle = C.yellow; c.lineWidth = 2.6; c.lineCap = "round";
  c.beginPath(); c.moveTo(cx, cy - 13); c.lineTo(cx, cy + 13); c.moveTo(cx - 10, cy + 2); c.lineTo(cx, cy - 6); c.lineTo(cx + 10, cy + 2); c.stroke();
  c.fillStyle = C.yellow; c.beginPath(); c.arc(cx, cy, 2.4, 0, Math.PI * 2); c.fill();

  // Wind arrow (top-left).
  const wxW = ctx.weather;
  if (wxW) {
    const rel = ((wxW.windDirDeg - hdg) * Math.PI) / 180;
    const bx = 54, by = 58, len = 20;
    // Wind blows FROM windDir; arrow points in the direction the wind travels (toward +180).
    const ax = -Math.sin(rel) * len, ay = Math.cos(rel) * len;
    c.strokeStyle = C.cyan; c.lineWidth = 2; c.beginPath(); c.moveTo(bx - ax * 0.5, by - ay * 0.5); c.lineTo(bx + ax, by + ay); c.stroke();
    c.fillStyle = C.cyan; c.beginPath(); c.arc(bx + ax, by + ay, 3, 0, Math.PI * 2); c.fill();
    void ac;
    txt(c, `${Math.round(wxW.windSpeedKt || 0)} kt`, bx, by + 28, 9, C.cyan, 700, "center", MONO);
  }
  // Top status row.
  panel(c, 6, 5, 408, 24, 3);
  txt(c, `GS ${Math.round(tl.gsKt || 0)}`, 40, 18, 11, C.white, 700, "center", MONO);
  txt(c, `TAS ${Math.round(tl.tasKt || 0)}`, 118, 18, 11, C.cyan, 700, "center", MONO);
  const ils = ctx.ils;
  txt(c, ils ? `ILS ${ils.ident || ""} ${Number(ils.frequency).toFixed(2)}` : (ctx.ap?.lateralMode || "NAV"), 232, 18, 10.5, C.magenta, 700, "center", MONO);
  txt(c, `RNG ${rangeNm} NM`, 366, 18, 10.5, C.dim, 700, "center", MONO);
  // Bearing / distance to next waypoint or runway.
  const c2 = tl.coords;
  if (ctx.destLabel) txt(c, ctx.destLabel, 12, h - 10, 9, C.dim, 600, "left", MONO);
  if (c2 && ctx.runway) {
    const dme = c2.dme / 1852;
    txt(c, `DME ${Math.abs(dme).toFixed(1)} NM ${dme >= 0 ? "TO" : "PAST"} RWY`, 408, h - 10, 9, C.cyan, 600, "right", MONO);
  }
}

/* ============================== ECAM ============================== */
function drawECAM(c, W, H, tl, ctx) {
  const h = (H / W) * 420;
  c.fillStyle = C.bg; c.fillRect(0, 0, 420, h);
  const ac = ctx.aircraft || {};
  const n = Math.max(1, ac.engines?.count || 2);
  const fma = ctx.fma || {};
  const t = ctx.time || 0;

  // Header
  panel(c, 6, 5, 408, 22, 3);
  txt(c, "ECAM · ENGINE / SYSTEMS", 16, 16, 10, C.dim, 700, "left", MONO);
  const limit = ctx.thrustLimit || (fma.aThr ? "CLB" : "MAN");
  txt(c, limit, 300, 16, 11, C.green, 700, "center", MONO);
  const utc = new Date();
  txt(c, `${String(utc.getUTCHours()).padStart(2, "0")}:${String(utc.getUTCMinutes()).padStart(2, "0")}Z`, 404, 16, 10, C.dim, 600, "right", MONO);

  // Engine columns
  const cols = Math.min(4, n);
  const top = 34, engW = 396 / cols;
  const n1Cols = tl.n1 || [];
  for (let i = 0; i < cols; i++) {
    const x0 = 12 + i * engW;
    panel(c, x0 + 2, top, engW - 6, 156, 5, "rgba(160,190,220,0.16)");
    txt(c, `ENG ${i + 1}`, x0 + engW / 2 - 1, top + 13, 10, C.dim, 700, "center", MONO);
    const n1 = Math.max(0, Math.min(110, (n1Cols[i] ?? 0) * 100));
    // N1 arc gauge
    const gx = x0 + engW / 2 - 1, gy = top + 66, gr = 34;
    c.lineWidth = 6; c.strokeStyle = "rgba(90,120,150,0.3)";
    c.beginPath(); c.arc(gx, gy, gr, Math.PI * 0.75, Math.PI * 2.25); c.stroke();
    const ang = Math.PI * 0.75 + (Math.min(110, n1) / 110) * Math.PI * 1.5;
    // colour zones
    c.strokeStyle = n1 > 100 ? C.red : n1 > 92 ? C.amber : C.green;
    c.beginPath(); c.arc(gx, gy, gr, Math.PI * 0.75, ang); c.stroke();
    c.strokeStyle = C.white; c.lineWidth = 2;
    c.beginPath(); c.moveTo(gx + Math.cos(ang) * (gr - 10), gy + Math.sin(ang) * (gr - 10)); c.lineTo(gx + Math.cos(ang) * (gr + 7), gy + Math.sin(ang) * (gr + 7)); c.stroke();
    txt(c, `${n1.toFixed(1)}`, gx, gy + 4, 18, C.white, 700, "center", MONO);
    txt(c, "N1 %", gx, gy + 20, 8.5, C.dim, 600, "center", MONO);
    txt(c, `EGT ${Math.round(tl.egt?.[i] ?? 0)}°C`, x0 + engW / 2 - 1, top + 124, 10, C.cyan, 600, "center", MONO);
    const ff = Math.round((tl.fuelFlowKgH || 0) / n);
    txt(c, `FF ${ff} kg/h`, x0 + engW / 2 - 1, top + 140, 9, C.dim, 600, "center", MONO);
  }

  // Systems grid
  const gy = 198;
  panel(c, 8, gy, 404, 108, 5, "rgba(160,190,220,0.16)");
  const gearLocked = (tl.gearPos ?? 0) > 0.92;
  const gearMoving = (tl.gearPos ?? 0) > 0.02 && !gearLocked;
  const gearCtl = ctx.controls?.gearDown;
  // Gear indicator
  txt(c, "GEAR", 24, gy + 16, 9, C.dim, 700, "left", MONO);
  const gearLamps = 3;
  for (let i = 0; i < gearLamps; i++) {
    const lx = 30 + i * 22, ly = gy + 38;
    c.strokeStyle = "rgba(160,190,220,0.4)"; c.lineWidth = 1.2; c.beginPath(); c.arc(lx, ly, 8, 0, Math.PI * 2); c.stroke();
    if (gearLocked) { c.fillStyle = C.green; c.beginPath(); c.arc(lx, ly, 6, 0, Math.PI * 2); c.fill(); }
    else if (gearMoving || gearCtl) { c.fillStyle = Math.floor(t * 4) % 2 ? C.amber : "rgba(255,178,62,0.3)"; c.beginPath(); c.arc(lx, ly, 6, 0, Math.PI * 2); c.fill(); }
    else { c.fillStyle = "rgba(120,140,160,0.35)"; c.beginPath(); c.arc(lx, ly, 6, 0, Math.PI * 2); c.fill(); }
  }
  txt(c, gearLocked ? "DOWN LOCKED" : gearMoving ? "IN TRANSIT" : "UP", 88, gy + 38, 9, gearLocked ? C.green : C.dim, 600, "left", MONO);
  // Flaps / speedbrake
  txt(c, "CONFIG", 164, gy + 16, 9, C.dim, 700, "left", MONO);
  txt(c, `FLAPS ${tl.flapLabel || 0}`, 164, gy + 38, 11, C.white, 700, "left", MONO);
  const sp = ctx.controls?.spoilers || 0;
  txt(c, sp > 0.04 ? `SPOILER ${Math.round(sp * 100)}%` : ctx.controls?.spoilersArmed ? "SPOILERS ARMED" : "SPOILERS STOWED", 164, gy + 57, 9.5, sp > 0.04 ? C.cyan : ctx.controls?.spoilersArmed ? C.green : C.dim, 600, "left", MONO);
  txt(c, `AUTO BRK ${ctx.controls?.autobrake ? ctx.controls.autobrake : "OFF"}${ctx.controls?.parkingBrake ? " · PARK BRK" : ""}`, 164, gy + 76, 9.5, ctx.controls?.parkingBrake ? C.amber : C.dim, 600, "left", MONO);
  // Weight & fuel
  txt(c, "WEIGHT", 292, gy + 16, 9, C.dim, 700, "left", MONO);
  txt(c, `FOB ${Math.round((tl.fuelKg || 0) / 100) / 10} t`, 292, gy + 37, 10.5, C.white, 700, "left", MONO);
  txt(c, `GW ${((tl.massKg || 0) / 1000).toFixed(1)} t`, 292, gy + 55, 10.5, C.white, 600, "left", MONO);
  txt(c, `PAY ${((tl.payloadKg || 0) / 1000).toFixed(1)} t`, 292, gy + 73, 9.5, C.dim, 600, "left", MONO);
  // Cabin / time
  txt(c, `FL${Math.round((tl.altFt || 0) / 100) || 0}  AGL ${Math.round(tl.aglFt || 0)} ft`, 24, gy + 76, 9.5, C.dim, 600, "left", MONO);
  txt(c, `STALL ${Math.round((ac.vSpeeds?.vsClean || 120) * 1.06)} kt`, 24, gy + 92, 8.5, C.faint, 600, "left", MONO);

  // Warnings & memos
  const msgs = [];
  if (tl.crashed) msgs.push([tl.crashReason || "CRASH", C.red]);
  if (tl.stallWarning) msgs.push(["STALL — LOWER NOSE / ADD THRUST", C.red]);
  if (tl.overspeedWarning) msgs.push(["OVERSPEED — REDUCE THRUST", C.red]);
  if (tl.vfeWarning) msgs.push(["FLAP LIMIT EXCEEDED", C.amber]);
  if (ctx.gpwsPullUp) msgs.push(["PULL UP — TERRAIN", C.red]);
  if (ctx.warnings?.length) for (const w of ctx.warnings) msgs.push([w, C.amber]);
  if (ctx.controls && ctx.controls.gearDown === false && tl.aglFt < 800 && !tl.onGround) msgs.push(["GEAR UP — LANDING AIRCRAFT", C.amber]);
  if (ctx.controls?.parkingBrake && (ctx.controls?.throttle || 0) > 0.2) msgs.push(["PARKING BRAKE SET", C.amber]);
  const my = gy + 118;
  for (let i = 0; i < Math.min(3, msgs.length); i++) {
    const [text, col] = msgs[i];
    panel(c, 8, my + i * 18, 404, 16, 3, col);
    txt(c, text, 16, my + i * 18 + 8.5, 9.5, col, 700, "left", MONO);
  }
  // System status line at the bottom.
  txt(c, `HYD ${ctx.failures?.hydraulicLeak ? "LEAK" : "NORM"} · ELEC NORM · ${fma.apOn ? "AP1" : "AP OFF"} · ${fma.aThr ? "A/THR" : "MAN THR"}`, 210, h - 8, 8.5, C.faint, 600, "center", MONO);
  void fma; void t;
}

/* ============================== Orchestrator ============================== */
export class InstrumentsDisplay {
  constructor({ pfd, nd, ecam, onError } = {}) {
    this.pfd = pfd; this.nd = nd; this.ecam = ecam;
    this.onError = onError || (() => {});
    this.sizes = new Map();
    this._errored = new Set();
    this._ro = new ResizeObserver(() => this.resize());
    for (const cv of [pfd, nd, ecam]) { if (cv) this._ro.observe(cv); }
    this.resize();
  }
  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    for (const cv of [this.pfd, this.nd, this.ecam]) {
      if (!cv) continue;
      const rect = cv.getBoundingClientRect();
      const w = Math.max(2, Math.round(rect.width * dpr)), h = Math.max(2, Math.round(rect.height * dpr));
      if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
    }
  }
  _prep(cv) {
    if (!cv) return null;
    const rect = cv.getBoundingClientRect();
    if (rect.width < 4 || rect.height < 4) return null;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = Math.max(2, Math.round(rect.width * dpr)), H = Math.max(2, Math.round(rect.height * dpr));
    if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
    const c = cv.getContext("2d");
    if (!c) return null;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, W, H);
    return { c, W, H };
  }
  render(tl, ctx) {
    const jobs = [[this.pfd, drawPFD, "pfd"], [this.nd, drawND, "nd"], [this.ecam, drawECAM, "ecam"]];
    for (const [cv, fn, key] of jobs) {
      if (!cv || this._errored.has(key)) continue;
      const p = this._prep(cv);
      if (!p) continue;
      try {
        // The drawing routines use a 420-unit-wide logical space; scale to the physical canvas.
        const k = p.W / 420;
        p.c.setTransform(k, 0, 0, k, 0, 0);
        fn(p.c, 420, (p.H / p.W) * 420, tl, ctx);
      } catch (err) {
        this._errored.add(key);
        console.error(`Instrument ${key} draw error`, err);
        this.onError(key, err);
      }
    }
  }
  resetErrors() { this._errored.clear(); }
  dispose() { this._ro?.disconnect(); }
}
