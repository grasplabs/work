// Small maths shared by the rig, the coat and the acting. Vectors are plain arrays.
export const TAU = Math.PI * 2;
export const clamp = (x, a = 0, b = 1) => (x < a ? a : x > b ? b : x);
export const mix = (a, b, t) => a + (b - a) * t;
export const smooth = (a, b, x) => {
  const t = clamp((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};
/** Starts and ends without a jerk: no speed and no acceleration at either end. */
export const ease = (t) => {
  const x = clamp(t);
  return x * x * x * (x * (x * 6 - 15) + 10);
};

export const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
export const mad = (a, b, s) => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
export const len = (a) => Math.sqrt(a[0] * a[0] + a[1] * a[1] + a[2] * a[2]); // Math.hypot takes four times as long, and leaves garbage
export const unit = (a) => {
  const l = len(a) || 1e-9;
  return [a[0] / l, a[1] / l, a[2] / l];
};
export const lerp3 = (a, b, t) => [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)];

// Turns, as quaternions [x, y, z, w].
export const qmul = (a, b) => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];
export const qaxis = (axis, angle) => {
  const s = Math.sin(angle / 2);
  return [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(angle / 2)];
};
/** Yaw to the side, pitch up, roll to the shoulder, in that order. */
export const qturn = (yaw, pitch, roll) =>
  qmul(qaxis([0, 1, 0], yaw), qmul(qaxis([1, 0, 0], -pitch), qaxis([0, 0, 1], -roll)));
export const qrot = (q, v) => {
  const [x, y, z, w] = q;
  const tx = 2 * (y * v[2] - z * v[1]);
  const ty = 2 * (z * v[0] - x * v[2]);
  const tz = 2 * (x * v[1] - y * v[0]);
  return [
    v[0] + w * tx + y * tz - z * ty,
    v[1] + w * ty + z * tx - x * tz,
    v[2] + w * tz + x * ty - y * tx,
  ];
};
export const qinv = (q) => [-q[0], -q[1], -q[2], q[3]];
/** The turn that carries the axes x, y, z onto these three (each at right angles to the others). */
export const qbasis = (x, y, z) => {
  const t = x[0] + y[1] + z[2];
  let q;
  if (t > 0) {
    const s = Math.sqrt(t + 1) * 2;
    q = [(y[2] - z[1]) / s, (z[0] - x[2]) / s, (x[1] - y[0]) / s, s / 4];
  } else if (x[0] > y[1] && x[0] > z[2]) {
    const s = Math.sqrt(1 + x[0] - y[1] - z[2]) * 2;
    q = [s / 4, (y[0] + x[1]) / s, (z[0] + x[2]) / s, (y[2] - z[1]) / s];
  } else if (y[1] > z[2]) {
    const s = Math.sqrt(1 + y[1] - x[0] - z[2]) * 2;
    q = [(y[0] + x[1]) / s, s / 4, (z[1] + y[2]) / s, (z[0] - x[2]) / s];
  } else {
    const s = Math.sqrt(1 + z[2] - x[0] - y[1]) * 2;
    q = [(z[0] + x[2]) / s, (z[1] + y[2]) / s, s / 4, (x[1] - y[0]) / s];
  }
  return q;
};

/** Column-major 4 by 4 from a turn, a place and a scale. */
export const matrix = (q, p, s = [1, 1, 1], out = new Float32Array(16)) => {
  const [x, y, z, w] = q;
  out[0] = (1 - 2 * (y * y + z * z)) * s[0];
  out[1] = 2 * (x * y + w * z) * s[0];
  out[2] = 2 * (x * z - w * y) * s[0];
  out[3] = 0;
  out[4] = 2 * (x * y - w * z) * s[1];
  out[5] = (1 - 2 * (x * x + z * z)) * s[1];
  out[6] = 2 * (y * z + w * x) * s[1];
  out[7] = 0;
  out[8] = 2 * (x * z + w * y) * s[2];
  out[9] = 2 * (y * z - w * x) * s[2];
  out[10] = (1 - 2 * (x * x + y * y)) * s[2];
  out[11] = 0;
  out[12] = p[0];
  out[13] = p[1];
  out[14] = p[2];
  out[15] = 1;
  return out;
};
export const matmul = (a, b, out = new Float32Array(16)) => {
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      out[c * 4 + r] =
        a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
    }
  }
  return out;
};
/** A camera at `eye` that looks at `at`: view times projection. */
export const camera = (eye, at, fov, aspect, roll = 0, near = 0.5, far = 60) => {
  const z = unit(sub(eye, at));
  const up = [Math.sin(roll), Math.cos(roll), 0];
  const x = unit(cross(up, z));
  const y = cross(z, x);
  const f = 1 / Math.tan(fov / 2);
  const view = new Float32Array([
    x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, -dot(x, eye), -dot(y, eye), -dot(z, eye), 1,
  ]);
  const proj = new Float32Array([
    f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) / (near - far), -1, 0, 0, (2 * far * near) / (near - far), 0,
  ]);
  return { vp: matmul(proj, view), eye, x, y, z, f, aspect };
};

/** The same numbers every time for the same seed. */
export const random = (seed) => {
  let s = (Math.floor(seed * 7919) + 48271) % 2147483647 || 1;
  return () => (s = (s * 48271) % 2147483647) / 2147483647;
};
/** Smooth wandering between -1 and 1, never repeating within a visit. */
export const drift = (t, seed = 0) =>
  (Math.sin(t * 1.0 + seed * 1.7) +
    Math.sin(t * 1.618 + seed * 2.9 + 1.3) * 0.7 +
    Math.sin(t * 0.731 + seed * 0.7 + 4.1) * 0.9) /
  2.6;

/** The same text for the same thing, in whatever order its parts were kept: a database may hand them back in another. */
export const written = (thing) =>
  JSON.stringify(thing, (_, v) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]])) : v));
