/**
 * Small vector / quaternion toolkit for the RMFS 6-DOF rigid-body core.
 * Conventions:
 *   - World frame: local NED (x = north, y = east, z = down), metres.
 *   - Body frame: x = forward, y = right, z = down.
 *   - Quaternion q = [w, x, y, z] rotates body -> world (NED).
 *   - Euler: heading clockwise from true north (rad), pitch nose-up (rad), roll right-wing-down (rad).
 */

export const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
export const lerp = (a, b, t) => a + (b - a) * t;
export const deg = (r) => (r * 180) / Math.PI;
export const rad = (d) => (d * Math.PI) / 180;
export const wrap360 = (d) => ((d % 360) + 360) % 360;
export const wrap180 = (d) => {
  const x = wrap360(d);
  return x > 180 ? x - 360 : x;
};
export const smoothstep = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
export const approach = (cur, target, maxDelta) => {
  if (cur < target) return Math.min(target, cur + maxDelta);
  if (cur > target) return Math.max(target, cur - maxDelta);
  return target;
};

export const v3 = {
  add: (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
  sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
  scale: (a, s) => [a[0] * s, a[1] * s, a[2] * s],
  dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
  cross: (a, b) => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ],
  len: (a) => Math.hypot(a[0], a[1], a[2]),
  norm: (a) => {
    const l = Math.hypot(a[0], a[1], a[2]);
    return l > 1e-12 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 0];
  },
};

export const q4 = {
  identity: () => [1, 0, 0, 0],
  conj: (q) => [q[0], -q[1], -q[2], -q[3]],
  mul: (a, b) => [
    a[0] * b[0] - a[1] * b[1] - a[2] * b[2] - a[3] * b[3],
    a[0] * b[1] + a[1] * b[0] + a[2] * b[3] - a[3] * b[2],
    a[0] * b[2] - a[1] * b[3] + a[2] * b[0] + a[3] * b[1],
    a[0] * b[3] + a[1] * b[2] - a[2] * b[1] + a[3] * b[0],
  ],
  norm: (q) => {
    const l = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
    return [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
  },
  scale: (q, s) => [q[0] * s, q[1] * s, q[2] * s, q[3] * s],
  rotate: (q, v) => {
    // v' = q * v * q^-1 (optimised form)
    const [w, x, y, z] = q;
    const tx = 2 * (y * v[2] - z * v[1]);
    const ty = 2 * (z * v[0] - x * v[2]);
    const tz = 2 * (x * v[1] - y * v[0]);
    return [
      v[0] + w * tx + (y * tz - z * ty),
      v[1] + w * ty + (z * tx - x * tz),
      v[2] + w * tz + (x * ty - y * tx),
    ];
  },
  rotateInv: (q, v) => q4.rotate(q4.conj(q), v),
  fromAxisAngle: (axis, angle) => {
    const a = v3.norm(axis);
    const s = Math.sin(angle / 2);
    return [Math.cos(angle / 2), a[0] * s, a[1] * s, a[2] * s];
  },
};

/** Rotation matrix (columns = body axes in NED) -> quaternion. */
export function quatFromBasis(f, r, d) {
  // R[row][col]
  const m00 = f[0], m01 = r[0], m02 = d[0];
  const m10 = f[1], m11 = r[1], m12 = d[1];
  const m20 = f[2], m21 = r[2], m22 = d[2];
  const tr = m00 + m11 + m22;
  let w, x, y, z;
  if (tr > 0) {
    const s = Math.sqrt(tr + 1) * 2;
    w = 0.25 * s;
    x = (m21 - m12) / s;
    y = (m02 - m20) / s;
    z = (m10 - m01) / s;
  } else if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(1 + m00 - m11 - m22) * 2;
    w = (m21 - m12) / s;
    x = 0.25 * s;
    y = (m01 + m10) / s;
    z = (m02 + m20) / s;
  } else if (m11 > m22) {
    const s = Math.sqrt(1 + m11 - m00 - m22) * 2;
    w = (m02 - m20) / s;
    x = (m01 + m10) / s;
    y = 0.25 * s;
    z = (m12 + m21) / s;
  } else {
    const s = Math.sqrt(1 + m22 - m00 - m11) * 2;
    w = (m10 - m01) / s;
    x = (m02 + m20) / s;
    y = (m12 + m21) / s;
    z = 0.25 * s;
  }
  return q4.norm([w, x, y, z]);
}

/** Build quaternion from heading (deg true), pitch (deg, nose up), roll (deg, right wing down). */
export function quatFromEuler(hdgDeg, pitchDeg, rollDeg) {
  const psi = rad(hdgDeg);
  const th = rad(pitchDeg);
  const ph = rad(rollDeg);
  const cp = Math.cos(psi), sp = Math.sin(psi);
  const ct = Math.cos(th), st = Math.sin(th);
  const cr = Math.cos(ph), sr = Math.sin(ph);
  // forward
  const f = [cp * ct, sp * ct, -st];
  // level right
  const r0 = [-sp, cp, 0];
  // down = forward x right
  const d0 = v3.cross(f, r0);
  const r = [r0[0] * cr + d0[0] * sr, r0[1] * cr + d0[1] * sr, r0[2] * cr + d0[2] * sr];
  const d = [-r0[0] * sr + d0[0] * cr, -r0[1] * sr + d0[1] * cr, -r0[2] * sr + d0[2] * cr];
  return quatFromBasis(f, r, d);
}

/** Extract heading/pitch/roll in degrees from body->NED quaternion. */
export function eulerFromQuat(q) {
  const f = q4.rotate(q, [1, 0, 0]);
  const r = q4.rotate(q, [0, 1, 0]);
  const d = q4.rotate(q, [0, 0, 1]);
  const hdg = wrap360(deg(Math.atan2(f[1], f[0])));
  const pitch = deg(Math.asin(clamp(-f[2], -1, 1)));
  const roll = deg(Math.atan2(r[2], d[2]));
  return { heading: hdg, pitch, roll };
}

/** Body axes in world NED from a quaternion. */
export function axesFromQuat(q) {
  return {
    forward: q4.rotate(q, [1, 0, 0]),
    right: q4.rotate(q, [0, 1, 0]),
    down: q4.rotate(q, [0, 0, 1]),
  };
}

/** Standard atmosphere density (kg/m³) and speed of sound (m/s). */
export function atmosphere(altM) {
  const h = Math.max(-500, Math.min(altM, 20000));
  const T = h < 11000 ? 288.15 - 0.0065 * h : 216.65;
  const p = h < 11000
    ? 101325 * Math.pow(T / 288.15, 5.25588)
    : 22632.1 * Math.exp((-9.80665 * (h - 11000)) / (287.05287 * 216.65));
  const rho = p / (287.05287 * T);
  const a = Math.sqrt(1.4 * 287.05287 * T);
  return { rho, a, T, p };
}
