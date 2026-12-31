/**
 * Procedural aircraft builder.
 * Builds a real binary glTF 2.0 (.glb) at runtime from the aircraft spec and livery palette.
 * Model axes: +X forward (nose), +Y up, +Z right wing. Units: metres.
 * Cesium loads it with forwardAxis=Axis.X, upAxis=Axis.Y.
 */
const DEG = Math.PI / 180;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

function hexToRgb(hex) {
  let h = String(hex || "#888888").replace("#", "");
  if (h.length === 3) h = h.split("").map((c) => c + c).join("");
  const n = parseInt(h, 16);
  if (!Number.isFinite(n)) return [0.5, 0.5, 0.5];
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}
function rgbCss(a) { return `rgb(${Math.round(a[0] * 255)},${Math.round(a[1] * 255)},${Math.round(a[2] * 255)})`; }
function mix(a, b, t) { return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]; }
function lum(c) { return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; }
function lighten(c, t) { return mix(c, [1, 1, 1], t); }
function darken(c, t) { return mix(c, [0, 0, 0], t); }
function contrastText(c) { return lum(c) > 0.58 ? "#111820" : "#ffffff"; }

function loadImage(src) {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function roundRect(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  ctx.lineTo(x + rr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
  ctx.lineTo(x, y + rr);
  ctx.quadraticCurveTo(x, y, x + rr, y);
  ctx.closePath();
}

/* ------------------------------------------------------------------ */
/* Livery textures                                                     */
/* ------------------------------------------------------------------ */

export function getLiveryCanvases(aircraft, livery, customImage = null) {
  const isBeluga = aircraft.id === "a330-belugaxl";
  const col = livery.colors || {};
  const base = hexToRgb(col.base || "#f2f4f7");
  const belly = hexToRgb(col.belly || "#dfe3e8");
  const stripe = hexToRgb(col.stripe || "#1f4e9c");
  const tail = hexToRgb(col.tail || "#1f3f7a");
  const tail2 = hexToRgb(col.tail2 || col.accent || "#e2b33c");
  const accent = hexToRgb(col.accent || "#ffffff");
  const title = hexToRgb(col.title || col.stripe || "#1a2330");
  const isCargo = !!livery.cargo || aircraft.role === "freighter" || aircraft.visual.cargoDoor || isBeluga;
  const showWindows = !isCargo && aircraft.visual.windowRows > 0;

  /* --------------------------- fuselage --------------------------- */
  const fw = 1024, fh = 256;
  const fc = document.createElement("canvas");
  fc.width = fw; fc.height = fh;
  const f = fc.getContext("2d");

  // Base paint with soft top-light gradient (reads well under 3D lighting).
  const bg = f.createLinearGradient(0, 0, 0, fh);
  bg.addColorStop(0, rgbCss(darken(base, 0.08)));
  bg.addColorStop(0.25, rgbCss(base));
  bg.addColorStop(0.75, rgbCss(base));
  bg.addColorStop(1, rgbCss(darken(base, 0.08)));
  f.fillStyle = bg;
  f.fillRect(0, 0, fw, fh);

  if (customImage) {
    // Custom community PNG: cover the whole unwrapped fuselage.
    const ir = customImage.width / customImage.height;
    const cr = fw / fh;
    let sw = customImage.width, sh = customImage.height, sx = 0, sy = 0;
    if (ir > cr) { sw = customImage.height * cr; sx = (customImage.width - sw) / 2; } else { sh = customImage.width / cr; sy = (customImage.height - sh) / 2; }
    f.drawImage(customImage, sx, sy, sw, sh, 0, 0, fw, fh);
  } else {
    // Belly colour band (texture v=0.5 is the keel).
    const bellyG = f.createLinearGradient(0, fh * 0.36, 0, fh * 0.64);
    bellyG.addColorStop(0, "rgba(0,0,0,0)");
    bellyG.addColorStop(0.22, rgbCss(belly));
    bellyG.addColorStop(0.78, rgbCss(belly));
    bellyG.addColorStop(1, "rgba(0,0,0,0)");
    if (livery.style !== "eurowhite" && livery.id !== "blank") {
      f.fillStyle = bellyG;
      f.fillRect(0, fh * 0.36, fw, fh * 0.28);
    }
    if (isBeluga) {
      // Fresh BelugaXL look: white whale body, deep blue keel, blue smile line.
      f.fillStyle = "#f2f7fb"; f.fillRect(0, 0, fw, fh);
      f.fillStyle = "#0e5aa7"; f.fillRect(0, fh * 0.455, fw, fh * 0.09);
      f.strokeStyle = "#0b2f6b"; f.lineWidth = 5;
      f.beginPath(); f.moveTo(fw * 0.56, fh * 0.415); f.bezierCurveTo(fw * 0.72, fh * 0.47, fw * 0.82, fh * 0.47, fw * 0.95, fh * 0.40); f.stroke();
      f.beginPath(); f.moveTo(fw * 0.56, fh * 0.585); f.bezierCurveTo(fw * 0.72, fh * 0.53, fw * 0.82, fh * 0.53, fw * 0.95, fh * 0.60); f.stroke();
      // Whale eyes on both sides of the nose.
      for (const ey of [0.34, 0.66]) {
        f.fillStyle = "#0b1e36"; f.beginPath(); f.arc(fw * 0.86, fh * ey, 10, 0, Math.PI * 2); f.fill();
        f.fillStyle = "#ffffff"; f.beginPath(); f.arc(fw * 0.863, fh * ey - 3, 3.2, 0, Math.PI * 2); f.fill();
      }
      f.fillStyle = "#0b2f6b";
      f.font = '900 58px "Barlow Condensed", "Arial Narrow", sans-serif';
      f.textAlign = "left"; f.textBaseline = "middle";
      f.fillText("BELUGAXL", fw * 0.30, fh * 0.64);
      f.fillText("AIRBUS TRANSPORT", fw * 0.30, fh * 0.36);
    } else {
      // Airline cheatlines.
      f.fillStyle = rgbCss(stripe); f.fillRect(0, fh * 0.365, fw, fh * 0.024);
      f.fillStyle = rgbCss(accent); f.fillRect(0, fh * 0.389, fw, fh * 0.008);
      f.fillStyle = rgbCss(stripe); f.fillRect(0, fh * 0.603, fw, fh * 0.024);
      f.fillStyle = rgbCss(accent); f.fillRect(0, fh * 0.594, fw, fh * 0.008);
      // Subtle tail-to-nose accent sweep on some styles.
      if (livery.style === "sweep" || livery.style === "modern") {
        f.fillStyle = rgbCss(tail2);
        f.beginPath(); f.moveTo(0, fh * 0.0); f.lineTo(fw * 0.16, 0); f.bezierCurveTo(fw * 0.09, fh * 0.12, fw * 0.05, fh * 0.18, 0, fh * 0.22); f.closePath(); f.fill();
        f.beginPath(); f.moveTo(0, fh); f.lineTo(fw * 0.16, fh); f.bezierCurveTo(fw * 0.09, fh * 0.88, fw * 0.05, fh * 0.82, 0, fh * 0.78); f.closePath(); f.fill();
      }
      // Titles on both sides (texture rows 0.25 = right, 0.75 = left).
      const txt = (livery.short || livery.name || "").toUpperCase().slice(0, 16);
      f.fillStyle = rgbCss(title);
      f.font = '900 52px "Barlow Condensed", "Arial Narrow", sans-serif';
      f.textAlign = "left"; f.textBaseline = "middle";
      f.fillText(txt, fw * 0.19, fh * 0.16, fw * 0.36);
      f.fillText(txt, fw * 0.19, fh * 0.84, fw * 0.36);
      // Registration near the tail.
      f.fillStyle = rgbCss(mix(title, base, 0.25));
      f.font = '700 18px "Barlow Condensed", "Arial Narrow", sans-serif';
      f.fillText(aircraft.registration || "", fw * 0.035, fh * 0.165);
      f.fillText(aircraft.registration || "", fw * 0.035, fh * 0.835);
    }
    if (aircraft.visual.cargoDoor && !isBeluga && livery.id !== "beluga_whale") {
      f.strokeStyle = "rgba(20,26,34,0.35)"; f.lineWidth = 2;
      f.strokeRect(fw * 0.60, fh * 0.39, fw * 0.075, fh * 0.22);
    }
  }

  // Passenger windows (drawn over both procedural and custom textures).
  if (showWindows) {
    const rows = [0.238, 0.762];
    for (const ry of rows) {
      f.fillStyle = "rgba(12,20,32,0.86)";
      const startU = aircraft.visual.bubble ? 0.30 : 0.115, endU = isBeluga ? 0.86 : 0.875;
      const step = 0.024;
      for (let u = startU; u < endU; u += step) {
        // door gaps
        if (Math.abs(u - 0.17) < 0.012 || Math.abs(u - 0.455) < 0.012 || Math.abs(u - 0.79) < 0.012) continue;
        roundRect(f, u * fw, ry * fh - fh * 0.015, fw * 0.0105, fh * 0.030, 3);
        f.fill();
      }
    }
    // Doors
    f.strokeStyle = "rgba(20,26,34,0.32)"; f.lineWidth = 2;
    for (const du of [0.17, 0.455, 0.79]) {
      const dh = fh * 0.13;
      f.beginPath(); f.moveTo(du * fw, 0.20 * fh); f.lineTo(du * fw, 0.20 * fh + dh); f.stroke();
    }
  }
  // Cockpit windows, drawn at the nose on both sides.
  f.fillStyle = "rgba(8,14,24,0.94)";
  for (const side of [-1, 1]) {
    const cy = fh * 0.5 + side * fh * 0.19;
    f.beginPath();
    f.moveTo(fw * 0.928, cy - fh * 0.045); f.lineTo(fw * 0.958, cy - fh * 0.03);
    f.lineTo(fw * 0.963, cy + fh * 0.015); f.lineTo(fw * 0.932, cy + fh * 0.035);
    f.closePath(); f.fill();
    f.beginPath();
    f.moveTo(fw * 0.968, cy - fh * 0.020); f.lineTo(fw * 0.980, cy - fh * 0.005);
    f.lineTo(fw * 0.980, cy + fh * 0.020); f.lineTo(fw * 0.970, cy + fh * 0.025);
    f.closePath(); f.fill();
  }
  if (isBeluga) {
    // Lower cockpit on the Beluga's chin.
    f.fillStyle = "rgba(8,14,24,0.94)";
    roundRect(f, fw * 0.905, fh * 0.468, fw * 0.036, fh * 0.064, 4); f.fill();
    f.fillStyle = "#f2f7fb";
  }

  /* ----------------------------- tail ----------------------------- */
  const tw = 512, th = 512;
  const tc = document.createElement("canvas");
  tc.width = tw; tc.height = th;
  const t = tc.getContext("2d");
  t.fillStyle = rgbCss(tail); t.fillRect(0, 0, tw, th);
  const style = isBeluga ? "emblem" : livery.style || "emblem";
  const tailLogo = (fill, fontPx = 250, text = (livery.mark || livery.short || "R").slice(0, 2)) => {
    t.fillStyle = fill;
    t.font = `900 ${fontPx}px "Barlow Condensed", "Arial Narrow", sans-serif`;
    t.textAlign = "center"; t.textBaseline = "middle";
    t.fillText(text.toUpperCase(), tw / 2, th * 0.47);
  };
  const mark = (livery.mark || (livery.short || "R").slice(0, 2)).toUpperCase();
  switch (style) {
    case "band": {
      t.fillStyle = rgbCss(tail2); t.fillRect(0, th * 0.70, tw, th * 0.22);
      t.fillStyle = rgbCss(accent); t.fillRect(0, th * 0.665, tw, th * 0.025);
      tailLogo(rgbCss(accent), 280, mark);
      break;
    }
    case "split": {
      t.fillStyle = rgbCss(tail2);
      t.beginPath(); t.moveTo(tw, 0); t.lineTo(tw, th); t.lineTo(tw * 0.18, th); t.closePath(); t.fill();
      t.fillStyle = rgbCss(accent);
      t.beginPath(); t.moveTo(tw * 0.42, 0); t.lineTo(tw * 0.55, 0); t.lineTo(0, th * 0.86); t.lineTo(0, th * 0.72); t.closePath(); t.fill();
      tailLogo(contrastText(mix(tail, tail2, 0.5)), 240, mark);
      break;
    }
    case "stripes": {
      t.save(); t.translate(tw / 2, th / 2); t.rotate(-0.5);
      for (let i = -4; i <= 4; i++) {
        t.fillStyle = i % 2 ? rgbCss(tail2) : rgbCss(mix(tail, tail2, 0.35));
        t.fillRect(-tw, i * 80, tw * 2, 40);
      }
      t.restore();
      t.fillStyle = rgbCss(tail); t.globalAlpha = 0.88; t.beginPath(); t.arc(tw / 2, th * 0.46, tw * 0.30, 0, Math.PI * 2); t.fill(); t.globalAlpha = 1;
      tailLogo(rgbCss(accent), 190, mark);
      break;
    }
    case "sweep": {
      const g = t.createLinearGradient(0, 0, tw, th);
      g.addColorStop(0, rgbCss(tail)); g.addColorStop(1, rgbCss(tail2));
      t.fillStyle = g; t.fillRect(0, 0, tw, th);
      t.fillStyle = rgbCss(accent); t.globalAlpha = 0.9;
      t.beginPath(); t.moveTo(0, th * 0.86); t.bezierCurveTo(tw * 0.4, th * 0.84, tw * 0.75, th * 0.72, tw, th * 0.42); t.lineTo(tw, th * 0.56); t.bezierCurveTo(tw * 0.7, th * 0.86, tw * 0.4, th * 0.94, 0, th * 0.96); t.closePath(); t.fill();
      t.globalAlpha = 1;
      tailLogo(rgbCss(accent), 290, mark);
      break;
    }
    case "minimal": {
      t.strokeStyle = rgbCss(tail2); t.lineWidth = 22;
      t.beginPath(); t.arc(tw / 2, th * 0.46, tw * 0.30, 0, Math.PI * 2); t.stroke();
      t.fillStyle = rgbCss(tail2); t.fillRect(0, th * 0.88, tw, th * 0.05);
      tailLogo(rgbCss(accent), 210, mark);
      break;
    }
    case "retro": {
      t.fillStyle = rgbCss(tail2); t.fillRect(0, 0, tw, th * 0.28);
      t.fillRect(0, th * 0.76, tw, th * 0.24);
      t.fillStyle = rgbCss(accent); t.fillRect(0, th * 0.31, tw, th * 0.035); t.fillRect(0, th * 0.70, tw, th * 0.035);
      tailLogo(rgbCss(accent), 240, mark);
      break;
    }
    case "colors":
    case "feather": {
      t.fillStyle = rgbCss(tail2);
      t.beginPath(); t.moveTo(0, 0); t.bezierCurveTo(tw * 0.55, th * 0.05, tw * 0.75, th * 0.45, 0, th * 0.78); t.closePath(); t.fill();
      t.fillStyle = rgbCss(accent); t.globalAlpha = 0.35;
      t.beginPath(); t.moveTo(tw, th); t.bezierCurveTo(tw * 0.5, th * 0.90, tw * 0.4, th * 0.55, tw, th * 0.34); t.closePath(); t.fill();
      t.globalAlpha = 1;
      tailLogo(rgbCss(accent), 260, mark);
      break;
    }
    case "emblem":
    default: {
      t.fillStyle = rgbCss(tail2);
      t.beginPath(); t.arc(tw / 2, th * 0.46, tw * 0.34, 0, Math.PI * 2); t.fill();
      t.fillStyle = rgbCss(tail);
      t.beginPath(); t.arc(tw / 2, th * 0.46, tw * 0.30, 0, Math.PI * 2); t.fill();
      t.fillStyle = rgbCss(accent);
      if (isBeluga) {
        // Whale tail fluke silhouette.
        t.beginPath();
        t.moveTo(tw * 0.5, th * 0.30); t.bezierCurveTo(tw * 0.58, th * 0.42, tw * 0.72, th * 0.44, tw * 0.78, th * 0.36);
        t.bezierCurveTo(tw * 0.70, th * 0.52, tw * 0.58, th * 0.56, tw * 0.53, th * 0.62); t.lineTo(tw * 0.47, th * 0.62);
        t.bezierCurveTo(tw * 0.42, th * 0.56, tw * 0.30, th * 0.52, tw * 0.22, th * 0.36);
        t.bezierCurveTo(tw * 0.28, th * 0.44, tw * 0.42, th * 0.42, tw * 0.5, th * 0.30); t.closePath(); t.fill();
      } else {
        tailLogo(rgbCss(accent), 230, mark);
      }
      break;
    }
  }
  // Common fin-base trim.
  t.fillStyle = "rgba(0,0,0,0.20)"; t.fillRect(0, th * 0.975, tw, th * 0.025);
  return { fuselage: fc, tail: tc };
}

/* ------------------------------------------------------------------ */
/* Geometry accumulator                                                */
/* ------------------------------------------------------------------ */

class MeshBuilder {
  constructor() { this.groups = new Map(); }
  _g(mat) {
    if (!this.groups.has(mat)) this.groups.set(mat, { pos: [], nor: [], uv: [], idx: [] });
    return this.groups.get(mat);
  }
  v(m, p, n, uv) {
    const g = this._g(m);
    const i = g.pos.length / 3;
    g.pos.push(p[0], p[1], p[2]);
    g.nor.push(n[0], n[1], n[2]);
    g.uv.push(uv ? uv[0] : 0, uv ? uv[1] : 0);
    return i;
  }
  triIndices(m, a, b, c) { const g = this._g(m); g.idx.push(a, b, c); }
  /** Flat-shaded triangle with outward normal from vertex order. */
  tri(m, a, b, c, ua = [0, 0], ub = [0, 0], uc = [0, 0]) {
    const n = faceNormal(a, b, c);
    const ia = this.v(m, a, n, ua), ib = this.v(m, b, n, ub), ic = this.v(m, c, n, uc);
    this.triIndices(m, ia, ib, ic);
  }
  quad(m, a, b, c, d, ua = [0, 0], ub = [0, 0], uc = [0, 0], ud = [0, 0]) {
    const n = faceNormal(a, b, c);
    const ia = this.v(m, a, n, ua), ib = this.v(m, b, n, ub), ic = this.v(m, c, n, uc), id = this.v(m, d, n, ud);
    this.triIndices(m, ia, ib, ic); this.triIndices(m, ia, ic, id);
  }
  /** Smooth-lit triangle with explicit normals. */
  triN(m, a, b, c, na, nb, nc, ua, ub, uc) {
    const ia = this.v(m, a, na, ua), ib = this.v(m, b, nb, ub), ic = this.v(m, c, nc, uc);
    this.triIndices(m, ia, ib, ic);
  }
  /** Axis-aligned box from min/max corners. */
  box(m, x0, y0, z0, x1, y1, z1) {
    const p = [
      [x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0],
      [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1],
    ];
    this.quad(m, p[4], p[5], p[6], p[7]); // +z
    this.quad(m, p[1], p[0], p[3], p[2]); // -z
    this.quad(m, p[5], p[1], p[2], p[6]); // +x
    this.quad(m, p[0], p[4], p[7], p[3]); // -x
    this.quad(m, p[7], p[6], p[2], p[3]); // +y
    this.quad(m, p[0], p[1], p[5], p[4]); // -y
  }
  /** Box connecting two points with a square cross-section. */
  strut(m, a, b, r) {
    const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
    const len = Math.hypot(dx, dy, dz) || 1;
    const ux = dx / len, uy = dy / len, uz = dz / len;
    // side vector
    let sx = 0, sy = -uz, sz = uy;
    if (Math.hypot(sx, sy, sz) < 0.01) { sx = 1; sy = 0; sz = 0; }
    const sl = Math.hypot(sx, sy, sz); sx /= sl; sy /= sl; sz /= sl;
    const tx = uy * sz - uz * sy, ty = uz * sx - ux * sz, tz = ux * sy - uy * sx;
    const corners = (p) => [
      [p[0] + (sx + tx) * r, p[1] + (sy + ty) * r, p[2] + (sz + tz) * r],
      [p[0] + (sx - tx) * r, p[1] + (sy - ty) * r, p[2] + (sz - tz) * r],
      [p[0] + (-sx - tx) * r, p[1] + (-sy - ty) * r, p[2] + (-sz - tz) * r],
      [p[0] + (-sx + tx) * r, p[1] + (-sy + ty) * r, p[2] + (-sz + tz) * r],
    ];
    const A = corners(a), B = corners(b);
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      this.quad(m, A[i], A[j], B[j], B[i]);
    }
  }
  /** Short cylinder/octagonal prism between two points. */
  cyl(m, a, b, r, sides = 8, caps = true) {
    const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
    const len = Math.hypot(dx, dy, dz) || 1e-5;
    const ux = dx / len, uy = dy / len, uz = dz / len;
    // orthonormal basis
    const ref = Math.abs(ux) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    let sx = uy * ref[2] - uz * ref[1], sy = uz * ref[0] - ux * ref[2], sz = ux * ref[1] - uy * ref[0];
    const sl = Math.hypot(sx, sy, sz) || 1; sx /= sl; sy /= sl; sz /= sl;
    const tx = uy * sz - uz * sy, ty = uz * sx - ux * sz, tz = ux * sy - uy * sx;
    const ringA = [], ringB = [];
    for (let i = 0; i < sides; i++) {
      const ang = (i / sides) * Math.PI * 2;
      const cx = Math.cos(ang) * r, cy = Math.sin(ang) * r;
      const ox = sx * cx + tx * cy, oy = sy * cx + ty * cy, oz = sz * cx + tz * cy;
      ringA.push([a[0] + ox, a[1] + oy, a[2] + oz]);
      ringB.push([b[0] + ox, b[1] + oy, b[2] + oz]);
    }
    for (let i = 0; i < sides; i++) {
      const j = (i + 1) % sides;
      this.quad(m, ringA[i], ringA[j], ringB[j], ringB[i]);
    }
    if (caps) {
      const ca = [a[0], a[1], a[2]], cb = [b[0], b[1], b[2]];
      for (let i = 1; i < sides - 1; i++) {
        this.tri(m, ca, ringA[0], ringA[i]);
        this.tri(m, cb, ringB[i], ringB[0]);
      }
    }
  }
}

function faceNormal(a, b, c) {
  const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
  const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
  const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  const l = Math.hypot(nx, ny, nz) || 1;
  return [nx / l, ny / l, nz / l];
}

/* ------------------------------------------------------------------ */
/* Aircraft part builders                                              */
/* ------------------------------------------------------------------ */

function fuselageCenterY(t, L, R) {
  return t < 0.3 ? R * 0.08 + 0.055 * L * Math.pow((0.3 - t) / 0.3, 1.7) : R * 0.08;
}

function addFuselage(mb, { L, R, segs = 20, stations = 24, mat = "fuselage", tStart = 0, tEnd = 1, uStart = 0, uEnd = 1, refT = true }) {
  // Reference L for fuselage upsweep so bubble sections line up.
  const rings = [];
  for (let k = 0; k <= stations; k++) {
    const q = k / stations;
    const t = tStart + (tEnd - tStart) * q;
    const x = -L / 2 + t * L;
    let r;
    if (t < 0.16) r = R * (0.14 + 0.86 * Math.pow(t / 0.16, 0.6));
    else if (t > 0.86) { const n = (t - 0.86) / 0.14; r = R * Math.max(0.035, Math.pow(Math.cos(n * Math.PI / 2), 0.62)); }
    else r = R;
    const cy = refT ? fuselageCenterY(t, L, R) : 0;
    const u = uStart + (uEnd - uStart) * q;
    const ring = [];
    for (let j = 0; j <= segs; j++) {
      const th = (j / segs) * Math.PI * 2;
      const c = Math.cos(th), s = Math.sin(th);
      ring.push({
        p: [x, cy + r * c, r * s],
        n: [0, c, s],
        uv: [u, j / segs],
      });
    }
    rings.push(ring);
  }
  for (let k = 0; k < stations; k++) {
    for (let j = 0; j < segs; j++) {
      const a = rings[k][j], b = rings[k + 1][j], c = rings[k + 1][j + 1], d = rings[k][j + 1];
      mb.triN(mat, a.p, c.p, b.p, a.n, c.n, b.n, a.uv, c.uv, b.uv);
      mb.triN(mat, a.p, d.p, c.p, a.n, d.n, c.n, a.uv, d.uv, c.uv);
    }
  }
  // Nose/tail caps.
  if (tStart <= 0.001) {
    const ring = rings[0];
    const cx = -L / 2, cy = fuselageCenterY(0, L, R);
    for (let j = 0; j < segs; j++) mb.tri(mat, [cx, cy, 0], ring[j + 1].p, ring[j].p, [0.02, 0.5], ring[j + 1].uv, ring[j].uv);
  }
}

function wingParams(ac) {
  const L = ac.lengthM, b = ac.wingspanM, R = ac.fuselageDiameterM / 2;
  const half = b / 2;
  const isA330 = ac.family === "A330";
  const rootChord = L * (isA330 ? 0.168 : 0.176);
  const tipChord = rootChord * (isA330 ? 0.24 : 0.215);
  const sweepTan = Math.tan((isA330 ? 30 : ac.generation === "MAX" ? 25.5 : 25) * DEG);
  const dihedral = (isA330 ? 5.5 : 6) * DEG;
  const yRoot = -R * 0.58;
  const zRoot = R * 0.42;
  const rootLE = L * 0.035;
  const xLEat = (frac) => rootLE - sweepTan * (frac * half - zRoot);
  const chordAt = (frac) => rootChord + (tipChord - rootChord) * ((frac * half - zRoot) / (half - zRoot));
  const yAt = (frac) => yRoot + Math.tan(dihedral) * (frac * half - zRoot);
  return { L, b, R, half, rootChord, tipChord, sweepTan, dihedral, yRoot, zRoot, rootLE, xLEat, chordAt, yAt, isA330 };
}

/** Add one swept lifting surface. spanEnd is a fraction of half-span (1 = full). */
function addLiftingSurface(mb, wp, sign, { mat, spanStart = 0, spanEnd = 1, chordScale = 1, yOffset = 0, zOffset = 0, xOffset = 0, thickness = 0.12, stations = 4 }) {
  const { half, sweepTan, zRoot, rootChord, tipChord } = wp;
  const halfZ = Math.max(1e-3, half - zRoot);
  const sections = [];
  for (let k = 0; k <= stations; k++) {
    const frac = spanStart + (spanEnd - spanStart) * (k / stations);
    const zAbs = frac * half + zOffset;
    const z = sign * zAbs;
    const s = (zAbs - zRoot) / halfZ;
    const xLE = wp.rootLE - sweepTan * (zAbs - zRoot) + xOffset;
    const c = Math.max(0.2, (rootChord + (tipChord - rootChord) * s) * chordScale);
    const yMid = wp.yRoot + Math.tan(wp.dihedral) * (zAbs - zRoot) + yOffset;
    const fList = [0, 0.06, 0.18, 0.38, 0.62, 0.84, 1];
    const top = [], bot = [];
    for (const f of fList) {
      const yt = Math.max(0.012, 5 * thickness * c * (0.2969 * Math.sqrt(f) - 0.126 * f - 0.3516 * f * f + 0.2843 * f ** 3 - 0.1015 * f ** 4));
      const x = xLE - f * c;
      top.push([x, yMid + yt, z]);
      bot.push([x, yMid - yt, z]);
    }
    sections.push({ top, bot, xLE, c, yMid, z });
  }
  for (let k = 0; k < sections.length - 1; k++) {
    const A = sections[k], B = sections[k + 1];
    for (let i = 0; i < 6; i++) {
      // top skin (outward up)
      if (sign > 0) mb.quad(mat, A.top[i], B.top[i], B.top[i + 1], A.top[i + 1]);
      else mb.quad(mat, A.top[i], A.top[i + 1], B.top[i + 1], B.top[i]);
      // bottom skin (outward down)
      if (sign > 0) mb.quad(mat, A.bot[i], A.bot[i + 1], B.bot[i + 1], B.bot[i]);
      else mb.quad(mat, A.bot[i], B.bot[i], B.bot[i + 1], A.bot[i + 1]);
    }
    // leading edge strip
    mb.quad(mat, A.top[0], A.bot[0], B.bot[0], B.top[0]);
    // trailing edge strip
    mb.quad(mat, A.top[6], B.top[6], B.bot[6], A.bot[6]);
  }
  // Tip cap.
  const T = sections[sections.length - 1];
  for (let i = 0; i < 6; i++) {
    if (sign > 0) mb.quad(mat, T.top[i], T.top[i + 1], T.bot[i + 1], T.bot[i]);
    else mb.quad(mat, T.top[i], T.bot[i], T.bot[i + 1], T.top[i + 1]);
  }
  return sections[sections.length - 1];
}

/** Winglet / wingtip fin. */
function addWinglet(mb, wp, sign, tipSection, ac, liveryColors) {
  const type = ac.visual.winglet || "none";
  if (type === "none") return;
  const h = Math.max(1.2, ac.visual.wingletM || 2.2);
  const tipZ = Math.abs(tipSection.z);
  const sweep = Math.tan((type === "sharklet" ? 38 : 34) * DEG);
  const cantDeg = type === "canted" ? 32 : type === "split-tip" ? 28 : type === "split-scimitar" ? 22 : type === "sharklet" ? 18 : 8;
  const buildFin = (height, dir, cantScale = 1) => {
    const sections = [];
    for (let k = 0; k <= 2; k++) {
      const s = k / 2;
      const yy = tipSection.yMid + dir * s * height;
      const zz = sign * (tipZ + Math.sin(cantDeg * DEG) * s * height * cantScale);
      const xLE = tipSection.xLE - sweep * s * height - (dir < 0 ? tipSection.c * 0.25 : 0);
      const c = tipSection.c * (1 - 0.48 * s);
      const th = 0.055 * c;
      const top = [], bot = [];
      for (const f of [0, 0.2, 0.5, 0.8, 1]) {
        const x = xLE - f * c;
        const yt = th * Math.sin(Math.PI * Math.min(1, Math.max(0, f * 0.9 + 0.05))) * 0.9 + 0.01;
        top.push([x, yy + yt, zz]); bot.push([x, yy - yt, zz]);
      }
      sections.push({ top, bot });
    }
    for (let k = 0; k < 2; k++) {
      const A = sections[k], B = sections[k + 1];
      for (let i = 0; i < 4; i++) {
        mb.quad("winglet", A.top[i], B.top[i], B.top[i + 1], A.top[i + 1]);
        mb.quad("winglet", A.bot[i], A.bot[i + 1], B.bot[i + 1], B.bot[i]);
      }
      mb.quad("winglet", A.top[0], A.bot[0], B.bot[0], B.top[0]);
      mb.quad("winglet", A.top[4], B.top[4], B.bot[4], A.bot[4]);
    }
    const T = sections[2];
    for (let i = 0; i < 4; i++) mb.quad("winglet", T.top[i], T.top[i + 1], T.bot[i + 1], T.bot[i]);
  };
  if (type === "split-scimitar") { buildFin(h, 1, 1.1); buildFin(h * 0.34, -1, 0.8); }
  else if (type === "split-tip") { buildFin(h * 0.95, 1, 1); buildFin(h * 0.42, -1, 0.7); }
  else buildFin(h, 1, 1);
}

/** Vertical stabilizer with tail livery texture. */
function addVerticalFin(mb, ac, R, cgH) {
  const L = ac.lengthM;
  const H = ac.heightM;
  const topY = H - cgH - 0.15;
  const baseY = fuselageCenterY(0.06, L, R) + R * 0.55;
  const finH = Math.max(2.6, topY - baseY);
  const baseLE = -0.32 * L;
  const rootChord = 0.135 * L;
  const tipChord = 0.062 * L;
  const maxShift = Math.max(1, 0.497 * L - Math.abs(baseLE) - tipChord);
  const shift = Math.min(Math.tan(40 * DEG) * finH, maxShift);
  const thick = Math.max(0.28, R * 0.16);
  const N = 2;
  const grid = [];
  for (let k = 0; k <= N; k++) {
    const s = k / N;
    const y = baseY + s * finH;
    const xLE = baseLE - shift * s;
    const c = rootChord + (tipChord - rootChord) * s;
    const th = thick * (1 - 0.6 * s);
    const row = [];
    for (let i = 0; i <= 3; i++) {
      const f = i / 3;
      const x = xLE - f * c;
      const camber = 0.05 * c * Math.sin(Math.PI * f) * (1 - 0.5 * s);
      row.push({
        pR: [x, y, camber + th / 2], pL: [x, y, camber - th / 2],
        uv: [f, 1 - s],
      });
    }
    grid.push(row);
  }
  for (let k = 0; k < N; k++) {
    for (let i = 0; i < 3; i++) {
      const a = grid[k][i], b = grid[k + 1][i], c = grid[k + 1][i + 1], d = grid[k][i + 1];
      // Right (+Z) face and left (-Z) face both carry the tail texture.
      mb.quad("tail", a.pR, d.pR, c.pR, b.pR, a.uv, d.uv, c.uv, b.uv);
      mb.quad("tail", a.pL, b.pL, c.pL, d.pL, a.uv, b.uv, c.uv, d.uv);
    }
  }
  // Leading edge, trailing edge and tip cap.
  for (let k = 0; k < N; k++) {
    mb.quad("tail", grid[k][0].pL, grid[k][0].pR, grid[k + 1][0].pR, grid[k + 1][0].pL);
    mb.quad("tail", grid[k][3].pR, grid[k][3].pL, grid[k + 1][3].pL, grid[k + 1][3].pR);
  }
  const tip = grid[N];
  for (let i = 0; i < 3; i++) mb.quad("tailSolid", tip[i].pL, tip[i].pR, tip[i + 1].pR, tip[i + 1].pL);
  return { baseY, finH, topY };
}

/** Nacelle loft along X. */
function addNacelle(mb, xc, yc, zc, fanR, len, { cowl = "engine", style = "hi" } = {}) {
  const prof = [
    [0.50, 0.82], [0.42, 0.95], [0.30, 1.0], [0.12, 1.0], [-0.08, 0.98],
    [-0.26, 0.93], [-0.36, 0.86], [-0.44, 0.74], [-0.50, 0.62],
  ].map(([fx, fr]) => [xc + fx * len, fr * fanR]);
  const segs = 14;
  const rings = prof.map(([x, r], idx) => {
    const ring = [];
    for (let j = 0; j <= segs; j++) {
      const th = (j / segs) * Math.PI * 2;
      const c = Math.cos(th), s = Math.sin(th);
      ring.push({ p: [x, yc + r * c, zc + r * s], n: [0, c, s] });
    }
    return ring;
  });
  for (let k = 0; k < rings.length - 1; k++) {
    const m = k === 0 ? "inletLip" : k >= rings.length - 3 ? "exhaust" : cowl;
    for (let j = 0; j < segs; j++) {
      const a = rings[k][j], b = rings[k + 1][j], c = rings[k + 1][j + 1], d = rings[k][j + 1];
      mb.triN(m, a.p, c.p, b.p, a.n, c.n, b.n);
      mb.triN(m, a.p, d.p, c.p, a.n, d.n, c.n);
    }
  }
  // Inlet interior: recessed fan face and lip.
  const frontX = prof[0][0] - 0.06 * len;
  const inner = 0.84 * fanR;
  const lipRing = [];
  const fanRing = [];
  for (let j = 0; j <= segs; j++) {
    const th = (j / segs) * Math.PI * 2;
    const c = Math.cos(th), s = Math.sin(th);
    lipRing.push([prof[0][0], yc + 0.80 * fanR * c, zc + 0.80 * fanR * s]);
    fanRing.push([frontX, yc + inner * c, zc + inner * s]);
  }
  for (let j = 0; j < segs; j++) {
    mb.quad("inlet", rings[0][j].p, rings[0][j + 1].p, lipRing[j + 1], lipRing[j]);
    mb.quad("inlet", lipRing[j], lipRing[j + 1], fanRing[j + 1], fanRing[j]);
  }
  const center = [frontX - 0.01 * len, yc, zc];
  for (let j = 0; j < segs; j++) {
    mb.tri("fan", center, fanRing[j], fanRing[j + 1]);
    mb.tri("inlet", center, fanRing[j + 1], fanRing[j]);
  }
  // Spinner.
  mb.cyl("fanHub", [frontX - 0.02 * len, yc, zc], [frontX + 0.05 * fanR, yc, zc], 0.20 * fanR, 8, true);
  // Exhaust plug.
  mb.cyl("exhaust", [xc - 0.5 * len, yc, zc], [xc - 0.66 * len, yc, zc], 0.36 * fanR, 10, true);
}

/* ------------------------------------------------------------------ */
/* Core aircraft assembly                                              */
/* ------------------------------------------------------------------ */

export function buildAircraftGeometry(aircraft, livery, config = {}) {
  const ac = aircraft;
  const gearDown = config.gearDown !== false;
  const flapsIdx = clamp(config.flaps ?? 0, 0, (ac.flapSettings?.length || 1) - 1);
  const flapRatio = ac.flapSettings?.[flapsIdx]?.ratio ?? 0;
  const spoilers = clamp(config.spoilers ?? 0, 0, 1);
  const mb = new MeshBuilder();
  const L = ac.lengthM, R = ac.fuselageDiameterM / 2, H = ac.heightM;
  const cgH = H * 0.33;
  const isRear = ac.visual.enginePlacement === "rear";
  const isBeluga = !!ac.visual.bubble;
  const wp = wingParams(ac);

  // Fuselage
  addFuselage(mb, { L, R, stations: 26, segs: 20, mat: "fuselage" });

  // BelugaXL oversized cargo bubble
  if (isBeluga) {
    const br = ac.visual.bubbleRadiusM || 4.1;
    const stations = 20, segs = 20;
    const t0 = 0.27, t1 = 0.945;
    const rings = [];
    for (let k = 0; k <= stations; k++) {
      const q = k / stations;
      const t = t0 + (t1 - t0) * q;
      const x = -L / 2 + t * L;
      const prof = Math.pow(Math.max(0.0001, Math.sin(Math.PI * q)), 0.42);
      const ry = br * prof * 0.96, rz = br * prof * 0.92;
      const cy = R * 0.50 + br * 0.10;
      const row = [];
      for (let j = 0; j <= segs; j++) {
        const th = (j / segs) * Math.PI * 2;
        const c = Math.cos(th), s = Math.sin(th);
        row.push({
          p: [x, cy + ry * c, rz * s],
          n: [0, c, s],
          uv: [0.26 + q * 0.60, j / segs],
        });
      }
      rings.push(row);
    }
    for (let k = 0; k < stations; k++) {
      for (let j = 0; j < segs; j++) {
        const a = rings[k][j], b = rings[k + 1][j], c = rings[k + 1][j + 1], d = rings[k][j + 1];
        mb.triN("fuselage", a.p, c.p, b.p, a.n, c.n, b.n, a.uv, c.uv, b.uv);
        mb.triN("fuselage", a.p, d.p, c.p, a.n, d.n, c.n, a.uv, d.uv, c.uv);
      }
    }
  }

  // Wings, winglets, flaps and spoilers
  for (const sign of [1, -1]) {
    const tip = addLiftingSurface(mb, wp, sign, { mat: "wing", spanStart: 0, spanEnd: 1, thickness: 0.13, stations: 5 });
    addWinglet(mb, wp, sign, tip, ac, livery.colors);
    if (flapRatio > 0.01) {
      addFlapPanel(mb, wp, sign, 0.06, 0.58, flapRatio * 34, false, "flap");
      if (flapRatio > 0.3) addFlapPanel(mb, wp, sign, 0.60, 0.80, flapRatio * 26, false, "flap");
    }
    if (spoilers > 0.04) {
      addFlapPanel(mb, wp, sign, 0.28, 0.84, spoilers * 42, true, "spoiler");
    }
    // Flap track fairings (always present, small canoes under the wing).
    for (const frac of [0.30, 0.52]) {
      const zAbs = frac * wp.half;
      const xLE = wp.rootLE - wp.sweepTan * (zAbs - wp.zRoot);
      const c = wp.chordAt(frac);
      const y = wp.yRoot + Math.tan(wp.dihedral) * (zAbs - wp.zRoot);
      mb.box("wing", xLE - c * 0.86, y - 0.62, sign * zAbs - 0.16, xLE - c * 0.46, y - 0.16, sign * zAbs + 0.16);
    }
  }

  // Horizontal stabilizer
  {
    const hHalf = ac.wingspanM * 0.152;
    const hRootChord = L * 0.085;
    const hTipChord = L * 0.032;
    const hRootLE = -0.405 * L;
    const hSweep = Math.tan(28 * DEG);
    const yRoot = fuselageCenterY(0.06, L, R) + R * 0.30;
    const zRoot = R * 0.18;
    const hwp = {
      half: zRoot + hHalf, zRoot, rootChord: hRootChord, tipChord: hTipChord, sweepTan: hSweep, yRoot, dihedral: 7 * DEG,
      rootLE: hRootLE + 0.25 * hRootChord,
      xLEat: () => 0, chordAt: () => 0, yAt: () => 0,
    };
    for (const sign of [1, -1]) addLiftingSurface(mb, hwp, sign, { mat: "stab", spanStart: 0.02, spanEnd: 1, thickness: 0.10, stations: 2 });
  }

  // Vertical fin
  addVerticalFin(mb, ac, R, cgH);

  // Engines
  const fanR = wp.isA330
    ? clamp(0.95 + ((ac.engines?.thrustKN || 300) - 250) * 0.0045, 0.95, 1.5)
    : clamp(0.50 + (ac.engines?.thrustKN || 100) * 0.0042, 0.55, 1.15);
  const nEnginesPerSide = Math.max(1, Math.round((ac.engines?.count || 2) / 2));
  if (isRear) {
    const len = Math.min(5.2, L * 0.135);
    for (const sign of [1, -1]) {
      const zc = sign * (R * 0.82 + fanR * 0.82);
      const yc = fuselageCenterY(0.24, L, R) + R * 0.30;
      const xc = -L * 0.285;
      addNacelle(mb, xc, yc, zc, fanR, len, { cowl: "engine" });
      // Pylon blending nacelle to fuselage.
      mb.box("wing", xc - len * 0.28, yc + fanR * 0.45, sign * R * 0.5, xc + len * 0.18, yc + fanR * 0.95, zc + sign * fanR * 0.2);
    }
  } else {
    for (const sign of [1, -1]) {
      for (let e = 0; e < nEnginesPerSide; e++) {
        const frac = nEnginesPerSide === 1 ? 0.36 : 0.30 + e * 0.26;
        const zAbs = frac * wp.half;
        const zc = sign * zAbs;
        const xEngineLE = wp.rootLE - wp.sweepTan * (zAbs - wp.zRoot);
        const len = fanR * (wp.isA330 ? 4.0 : 4.25);
        const xc = xEngineLE + fanR * 0.55 + (e === 0 ? 0.15 * len * 0 : 0);
        const yWing = wp.yRoot + Math.tan(wp.dihedral) * (zAbs - wp.zRoot);
        const yc = yWing - fanR * 0.95 - (wp.isA330 ? 0.35 : 0.22);
        addNacelle(mb, xc, yc, zc, fanR, len, { cowl: "engine" });
        // Pylon
        mb.box("wing", xc - len * 0.36, yc + fanR * 0.55, zc - 0.16, xc + len * 0.16, yWing + 0.12, zc + 0.16);
      }
    }
    // MRTT hose/drogue pods under the wings.
    if (ac.visual.tankerPods) {
      for (const sign of [1, -1]) {
        const frac = 0.66;
        const zAbs = frac * wp.half;
        const xLE = wp.rootLE - wp.sweepTan * (zAbs - wp.zRoot);
        const y = wp.yRoot + Math.tan(wp.dihedral) * (zAbs - wp.zRoot) - 0.95;
        addNacelle(mb, xLE + 1.3, y, sign * zAbs, 0.38, 3.4, { cowl: "wing" });
        mb.box("wing", xLE - 0.4, y + 0.25, sign * zAbs - 0.09, xLE + 0.8, y + 0.95, sign * zAbs + 0.09);
      }
    }
  }

  // Landing gear
  if (gearDown) {
    const wheelR = wp.isA330 ? 0.68 : 0.52;
    const wheelW = wp.isA330 ? 0.42 : 0.30;
    const wheelY = -cgH + wheelR;
    // Nose gear
    {
      const nx = 0.315 * L;
      const topY = -R * 0.72;
      mb.strut("gear", [nx, topY, 0], [nx, wheelY, 0], wp.isA330 ? 0.16 : 0.11);
      mb.box("gear", nx - 0.45, wheelY - 0.05, -0.06, nx + 0.25, wheelY + 0.05, 0.06);
      for (const dz of [-1, 1]) {
        mb.cyl("tire", [nx, wheelY, dz * 0.20 - wheelW / 2], [nx, wheelY, dz * 0.20 + wheelW / 2], wheelR, 12, true);
        mb.cyl("hub", [nx, wheelY, dz * 0.20 + wheelW / 2], [nx, wheelY, dz * 0.20 + wheelW / 2 + 0.03], wheelR * 0.45, 8, true);
      }
      mb.box("gear", nx - 0.5, topY - 0.1, -0.25, nx + 0.2, topY + 0.1, 0.25);
    }
    // Main gear
    for (const sign of [1, -1]) {
      const zBase = sign * (R * 1.20);
      const topY = -R * 0.55;
      if (wp.isA330) {
        // 4-wheel bogie.
        for (const zSide of [-1, 1]) {
          const zg = zBase + zSide * 0.72;
          mb.strut("gear", [0.0, topY, sign * R * 0.7], [-0.12, wheelY + 0.45, zg], 0.16);
          mb.box("gear", -0.12 - 0.70, wheelY + 0.35, zg - 0.13, -0.12 + 0.70, wheelY + 0.55, zg + 0.13);
        }
        for (const ax of [-0.62, 0.42]) {
          for (const zSide of [-1, 1]) {
            const zg = zBase + zSide * 0.72;
            mb.cyl("tire", [ax, wheelY, zg - wheelW / 2], [ax, wheelY, zg + wheelW / 2], wheelR, 12, true);
            mb.cyl("hub", [ax, wheelY, zg + sign * (wheelW / 2 + 0.005)], [ax, wheelY, zg + sign * (wheelW / 2 + 0.035)], wheelR * 0.46, 8, true);
          }
        }
      } else {
        // Twin-wheel main gear.
        mb.strut("gear", [0.0, topY, sign * R * 0.72], [-0.05, wheelY, zBase], 0.12);
        mb.box("gear", -0.40, wheelY - 0.06, zBase - 0.05, 0.30, wheelY + 0.06, zBase + 0.05);
        for (const zSide of [-1, 1]) {
          const zg = zBase + zSide * 0.24;
          mb.cyl("tire", [-0.05, wheelY, zg - wheelW / 2], [-0.05, wheelY, zg + wheelW / 2], wheelR, 12, true);
          mb.cyl("hub", [-0.05, wheelY, zg + sign * (wheelW / 2 + 0.005)], [-0.05, wheelY, zg + sign * (wheelW / 2 + 0.035)], wheelR * 0.46, 8, true);
        }
      }
    }
  }

  return { mb, cgH, isRear, wp, R, L, H };
}

/** Deflected flap/spoiler panel attached at the wing trailing edge (or upper mid-chord for spoilers). */
function addFlapPanel(mb, wp, sign, sStart, sEnd, deflectDeg, isSpoiler, mat) {
  const { half, zRoot, sweepTan, rootLE, rootChord, tipChord, dihedral, yRoot } = wp;
  const halfZ = half - zRoot;
  const k = Math.tan(deflectDeg * DEG);
  const st = [];
  const nSpan = 3;
  for (let i = 0; i <= nSpan; i++) {
    const frac = sStart + (sEnd - sStart) * (i / nSpan);
    const zAbs = frac * half;
    const s = (zAbs - zRoot) / halfZ;
    const xLE = rootLE - sweepTan * (zAbs - zRoot);
    const c = rootChord + (tipChord - rootChord) * s;
    const y = yRoot + Math.tan(dihedral) * (zAbs - zRoot);
    const hingeF = isSpoiler ? 0.56 : 0.80;
    const hingeX = xLE - hingeF * c;
    const panelC = (isSpoiler ? 0.20 : 0.20) * c;
    const dx = panelC * Math.cos(Math.abs(deflectDeg * DEG));
    const dy = panelC * k * (isSpoiler ? 1 : -1);
    const hx = hingeX, hy = y + (isSpoiler ? 0.06 : -0.03);
    const tx = hx - dx, ty = hy + dy;
    const th = 0.035 * c + 0.025;
    st.push({
      hTop: [hx, hy + th, sign * zAbs], hBot: [hx, hy - th * 0.6, sign * zAbs],
      tTop: [tx, ty + th * 0.6, sign * zAbs], tBot: [tx, ty - th * 0.5, sign * zAbs],
    });
  }
  for (let i = 0; i < nSpan; i++) {
    const a = st[i], b = st[i + 1];
    mb.quad(mat, a.hTop, b.hTop, b.tTop, a.tTop);
    mb.quad(mat, a.hBot, a.tBot, b.tBot, b.hBot);
    mb.quad(mat, a.tTop, b.tTop, b.tBot, a.tBot);
  }
}

/* ------------------------------------------------------------------ */
/* GLB encoder                                                         */
/* ------------------------------------------------------------------ */

function canvasToPngBytes(canvas) {
  return new Promise((resolve, reject) => {
    if (canvas.toBlob) {
      canvas.toBlob(async (blob) => {
        if (!blob) { reject(new Error("Canvas PNG encode failed")); return; }
        resolve(new Uint8Array(await blob.arrayBuffer()));
      }, "image/png");
    } else reject(new Error("Canvas not supported"));
  });
}

function colorToLinear(hex) {
  const c = hexToRgb(hex);
  return c.map((v) => Math.pow(v, 2.2));
}

function concatBytes(chunks) {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}

function pad4(n) { return (4 - (n % 4)) % 4; }

export async function buildAircraftGLB({ aircraft, livery, config = {}, customImageUrl = null }) {
  try { if (document.fonts && document.fonts.load) { await document.fonts.load('900 64px "Barlow Condensed"'); await document.fonts.load('700 24px "Barlow Condensed"'); } } catch { /* fallback fonts */ }
  let customImg = null;
  if (customImageUrl) customImg = await loadImage(customImageUrl);
  const { mb, cgH } = buildAircraftGeometry(aircraft, livery, config);
  const { fuselage, tail } = getLiveryCanvases(aircraft, livery, customImg);
  const [fusPng, tailPng] = await Promise.all([canvasToPngBytes(fuselage), canvasToPngBytes(tail)]);

  const col = livery.colors || {};
  const base = hexToRgb(col.base || "#eef1f4");
  const wingHex = rgbToHex(mix(mix(base, [0.80, 0.83, 0.86], 0.72), [0.9, 0.9, 0.9], 0.1));
  const stabHex = rgbToHex(mix(base, [0.86, 0.88, 0.9], 0.55));
  const engineHex = col.engine || "#b9c0c8";
  const wingletHex = col.winglet || col.tail || "#334155";

  const matDefs = {
    fuselage: { tex: 0, metallic: 0.25, rough: 0.42, doubleSided: true },
    tail: { tex: 1, metallic: 0.25, rough: 0.42, doubleSided: true },
    tailSolid: { hex: col.tail || "#1f3f7a", metallic: 0.25, rough: 0.45, doubleSided: true },
    wing: { hex: wingHex, metallic: 0.38, rough: 0.42, doubleSided: true },
    stab: { hex: stabHex, metallic: 0.32, rough: 0.45, doubleSided: true },
    winglet: { hex: wingletHex, metallic: 0.3, rough: 0.4, doubleSided: true },
    engine: { hex: engineHex, metallic: 0.5, rough: 0.34, doubleSided: true },
    inletLip: { hex: col.accent || "#d6dbe1", metallic: 0.65, rough: 0.25, doubleSided: true },
    inlet: { hex: "#14181e", metallic: 0.15, rough: 0.85, doubleSided: true },
    fan: { hex: "#2a3038", metallic: 0.6, rough: 0.45, doubleSided: true },
    fanHub: { hex: "#858d97", metallic: 0.7, rough: 0.35, doubleSided: true },
    exhaust: { hex: "#6a6560", metallic: 0.75, rough: 0.42, doubleSided: true },
    gear: { hex: "#7d848c", metallic: 0.7, rough: 0.38, doubleSided: true },
    tire: { hex: "#15171a", metallic: 0.02, rough: 0.95, doubleSided: true },
    hub: { hex: "#b4bac2", metallic: 0.65, rough: 0.32, doubleSided: true },
    flap: { hex: "#c9cdd2", metallic: 0.35, rough: 0.45, doubleSided: true },
    spoiler: { hex: "#a9afb6", metallic: 0.35, rough: 0.45, doubleSided: true },
  };

  const binChunks = [];
  let binLength = 0;
  const bufferViews = [], accessors = [], primitives = [], materials = [];
  const addView = (typed, target = undefined) => {
    const bytes = new Uint8Array(typed.buffer, typed.byteOffset, typed.byteLength);
    const padding = pad4(binLength);
    if (padding) { binChunks.push(new Uint8Array(padding)); binLength += padding; }
    const view = { buffer: 0, byteOffset: binLength, byteLength: bytes.byteLength };
    if (target) view.target = target;
    bufferViews.push(view);
    binChunks.push(bytes.slice());
    binLength += bytes.byteLength;
    return bufferViews.length - 1;
  };

  // Images and textures first.
  const imgViews = [];
  for (const png of [fusPng, tailPng]) {
    const padding = pad4(binLength);
    if (padding) { binChunks.push(new Uint8Array(padding)); binLength += padding; }
    bufferViews.push({ buffer: 0, byteOffset: binLength, byteLength: png.byteLength });
    binChunks.push(png); binLength += png.byteLength;
    imgViews.push(bufferViews.length - 1);
  }

  // Materials & primitives.
  let matCounter = 0;
  const usedMats = [...mb.groups.keys()].filter((k) => mb.groups.get(k).pos.length > 0);
  const matIndex = {};
  for (const key of usedMats) matIndex[key] = matCounter++;

  for (const key of usedMats) {
    const def = matDefs[key] || matDefs.wing;
    const pbr = { metallicFactor: def.metallic ?? 0.3, roughnessFactor: def.rough ?? 0.5 };
    if (def.tex != null) pbr.baseColorTexture = { index: def.tex };
    else { const c = colorToLinear(def.hex || "#888888"); pbr.baseColorFactor = [c[0], c[1], c[2], 1]; }
    const mat = { name: key, pbrMetallicRoughness: pbr, doubleSided: !!def.doubleSided };
    if (key === "fuselage") { mat.alphaMode = "OPAQUE"; }
    materials.push(mat);

    const g = mb.groups.get(key);
    const posArr = new Float32Array(g.pos);
    const norArr = new Float32Array(g.nor);
    const uvArr = new Float32Array(g.uv);
    const idxArr = new Uint32Array(g.idx);
    const vPos = addView(posArr, 34962);
    const vNor = addView(norArr, 34962);
    const vUv = addView(uvArr, 34962);
    const vIdx = addView(idxArr, 34963);
    const count = posArr.length / 3;
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < count; i++) {
      for (let a = 0; a < 3; a++) {
        const v = posArr[i * 3 + a];
        if (v < min[a]) min[a] = v;
        if (v > max[a]) max[a] = v;
      }
    }
    const accPos = accessors.push({ bufferView: vPos, componentType: 5126, count, type: "VEC3", min, max }) - 1;
    const accNor = accessors.push({ bufferView: vNor, componentType: 5126, count, type: "VEC3" }) - 1;
    const accUv = accessors.push({ bufferView: vUv, componentType: 5126, count, type: "VEC2" }) - 1;
    const accIdx = accessors.push({ bufferView: vIdx, componentType: 5125, count: idxArr.length, type: "SCALAR" }) - 1;
    primitives.push({
      attributes: { POSITION: accPos, NORMAL: accNor, TEXCOORD_0: accUv },
      indices: accIdx, material: matIndex[key], mode: 4,
    });
  }

  const gltf = {
    asset: { version: "2.0", generator: "RMFS procedural aircraft builder" },
    scene: 0,
    scenes: [{ nodes: [0], name: aircraft.name }],
    nodes: [{ mesh: 0, name: aircraft.id }],
    meshes: [{ name: "aircraft", primitives }],
    materials,
    textures: [{ sampler: 0, source: 0 }, { sampler: 0, source: 1 }],
    images: [{ bufferView: imgViews[0], mimeType: "image/png", name: "fuselage" }, { bufferView: imgViews[1], mimeType: "image/png", name: "tail" }],
    samplers: [{ magFilter: 9729, minFilter: 9987, wrapS: 33071, wrapT: 33071 }],
    accessors, bufferViews,
    buffers: [{ byteLength: binLength }],
  };
  if (gltf.buffers[0].byteLength === 0) throw new Error("Empty GLB");
  // Pad binary chunk to 4 bytes.
  const binPad = pad4(binLength);
  if (binPad) binChunks.push(new Uint8Array(binPad));
  const bin = concatBytes(binChunks);
  gltf.buffers[0].byteLength = bin.length;
  const jsonStr = JSON.stringify(gltf);
  const enc = new TextEncoder();
  let jsonBytes = enc.encode(jsonStr);
  const jsonPad = pad4(jsonBytes.length);
  if (jsonPad) {
    const padded = new Uint8Array(jsonBytes.length + jsonPad);
    padded.set(jsonBytes); padded.fill(0x20, jsonBytes.length);
    jsonBytes = padded;
  }
  const total = 12 + 8 + jsonBytes.length + 8 + bin.length;
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546C67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, total, true);
  dv.setUint32(12, jsonBytes.length, true);
  dv.setUint32(16, 0x4e4f534a, true);
  out.set(jsonBytes, 20);
  const binHeader = 20 + jsonBytes.length;
  dv.setUint32(binHeader, bin.length, true);
  dv.setUint32(binHeader + 4, 0x004e4942, true);
  out.set(bin, binHeader + 8);
  return { glb: out, cgH, triangles: primitives.reduce((s, p) => s + accessors[p.indices].count / 3, 0), materialsCount: materials.length };
}

function rgbToHex(c) {
  return "#" + c.map((v) => clamp(Math.round(v * 255), 0, 255).toString(16).padStart(2, "0")).join("");
}

/** Stable cache key for the GLB configuration. */
export function glbCacheKey(aircraftId, liveryId, config = {}) {
  return [
    aircraftId, liveryId, config.gearDown ? 1 : 0, config.flaps ?? 0, Math.round((config.spoilers ?? 0) * 10),
  ].join("|");
}
