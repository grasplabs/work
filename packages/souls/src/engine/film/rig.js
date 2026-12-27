// The skeleton that isn't one: from a handful of numbers that say how he stands to everything the
// brush needs. No time and no feeling in here: the same stance always gives the same picture.
// Every pose is said in Cairn's measures, whoever strikes it: here it is fitted to the build of the one who does.
import { FREE, SLEEVE, WEB, joints } from "./geometry.js";
import { GAP, along, hang } from "./hang.js";
import { add, clamp, cross, dot, drift, ease, len, lerp3, mad, matrix, mix, mul, qaxis, qmul, qrot, qturn, smooth, sub, unit } from "./math.js";
import { ARCS, ARM, CROWN, KIN, RINGS, SIZE, TOUCH, slots } from "./shaders.js";
import { formOf } from "./shapes.js";
import { hex } from "./colour.js";
import { hands } from "./poses.js";
import { skin } from "./look.js";
import { foundInC, rigInC } from "./rig-core.js";

/** How he stands when nothing asks anything of him. */
export const stance = () => ({
  at: [0, 0, 0],
  size: 1, // all of him, from the ground up
  turn: 0,
  tilt: 0, // to a side, rocking on what he sits on
  pitch: 0, // forward and back
  squash: 1,
  breath: 0,
  twist: 0,
  sway: 0,
  bend: [0, 0],
  belly: [0, 0, 0],
  wide: 0,
  only: 0, // 1: only his head, his body drawn up into it
  bare: 0, // 1: his body is there, but his arms are still in it
  sunk: 0, // 1: what of him is below the floor lies flat on it, as a pool of light
  head: { at: [0, 0, 0], yaw: 0, pitch: 0, roll: 0, squash: 1 },
  face: {
    cheek: 0, gazeX: 0, gazeY: 0, glow: 1, y: 0, there: 1, // 0: a head without eyes
    L: { open: 1, upper: 0, lower: 0, slant: 0, w: 0.132, h: 0.18, bend: 0, square: 0 },
    R: { open: 1, upper: 0, lower: 0, slant: 0, w: 0.132, h: 0.18, bend: 0, square: 0 },
  },
  // Hands: where the wrist is, where the fingers point, where the palm faces. x counts outward on either side.
  arms: [0, 1].map(() => ({
    // reach: how long he makes them. rest: 1 it does nothing, and lies or hangs as he is built; 0 it is where `at` says.
    at: [0.84, 0.5, 0.42], aim: [-0.05, -1, 0.06], palm: [-0.95, 0, 0.3], elbow: [1, 0, 0.1], lift: 0, reach: 0.86, rest: 1, head: 0,
    whip: [0, 0, 0], // how far the middle of it is ahead of a hand that gets going, or behind one that stops
    digits: [[0.3, 0.3, 0.12, 0], [-0.4, 0.3, 0.2, 0.1]],
    // tied: how much his wrist is held at `to`, a place in his own space at rest (x counts outward): on somebody he hugs (together.js).
    // free: 1 his hand is counted from his shoulder alone, and not from his skin where it is near that.
    // grown: how large his hand is beside what it is: in a pile of them each has to be seen (together/hands.js).
    tied: 0, to: [0, 0, 0], free: 0, grown: 1,
  })),
  heart: 0.5,
  light: 1,
  aura: 0.6,
  night: 0,
  crown: 1, // how far what grows on his head stands up
  thin: 0, // and how thin it is drawn out: 1 a thread
  skin: null, // how he ends, his lines and his glow, when it is not the usual (look.js)
  slosh: [0, 0, 0], // the lights inside him lag behind when he moves
  tints: null,
  // His second colours, when he has two (`two` in his build): of who he is, and of who he is turning into.
  two: null, headTwo: null, twoB: null, headTwoB: null,
  tintsB: null, // the light inside him that he is turning into
  headTints: null,
  headTintsB: null,
  turning: { skin: -9, swell: 0, light: 0, seed: 0, ragged: 1, whole: 0, falls: 0 }, // falls: 1 when it runs down from his crown
  rings: [], // what runs over his skin: { from: where it began, front: how far it has come, high, wide, light }
  touches: [],
  // Whoever stands close to him, each as { a: [x, y, z, r] at his foot, b: the same at his crown, c: [r, g, b, how much] }; how warm it
  // is among them, and the place that warmth comes from; a ring of light that runs from him to the others as [x, z, how far, how
  // bright], how golden it is, and how many times as large as usual the floor is that he lights (together.js).
  kin: [], warm: 0, hearth: null, call: null, golden: 0, ground: 1,
});

/** The ways two colours can lie on him, in the order of `pattern` in shaders.js, and how much of the second his foot has. */
export const PATTERNS = { halves: [1, 0.5], dipped: [2, 1], hood: [3, 0], belly: [4, 0], tips: [5, 1], swirl: [6, 0.5], marble: [7, 0.5], head: [8, 0], jumper: [9, 0] };
const patternOf = ({ build: { two } }) => (two ? [PATTERNS[two.how]?.[0] ?? 0, two.turn ?? 0] : [0, 0]);
const footOf = ({ build: { two } }) => (two ? PATTERNS[two.how]?.[1] ?? 0 : 0);
/** A hand at ease: how far each part is spread, how it bends twice, and how long it is. The last is his thumb. */
// A little spread, so that the mitten is as broad at its end as in its palm, and the thumb lies along it.
const EASY = [[0.12, 0.1, 1, 0.7], [-0.52, 0.3, 0.2, 0.2]];
const SOFT = 0.03; // and at rest his thumb is all in it: nothing of it shows
const FLOW = 0.35; // how much his forearm bends along with his mitt
const REST = hands.rest.at;
const lightOf = (h) => hex(h).map((v) => v ** 2.2);
/** The colour his head has at a place, from its lights and what each of them shines with (headInner in shaders.js). */
const shines = (lamps, tints, at) => {
  const c = [0, 0, 0];
  let all = 1e-5;
  lamps.forEach(([x, y, z, wide, power], i) => {
    const w = power * Math.exp((-0.5 * ((x - at[0]) ** 2 + (y - at[1]) ** 2 + (z - at[2]) ** 2)) / wide ** 2);
    all += w;
    for (let k = 0; k < 3; k++) c[k] += tints[i][k] * w;
  });
  return c.map((v) => v / all);
};
const NONE = [0, 0, 0, 0];
const atEase = new WeakMap();
/** What grows on his head has its own light. With `moody` it is his own skin, and a feeling turns it as it turns his head. */
function tintOf(c, s, { headLights }, whose) {
  const own = lightOf(c.light);
  const moody = c.moody ?? 0.35; // even what has a colour of its own goes a little way with him
  if (!moody || !s.headTints) return own;
  if (!atEase.has(c)) atEase.set(c, shines(headLights, headLights.map((l) => lightOf(l[5])), c.at));
  const was = atEase.get(c);
  // On its way into somebody else it is the one's or the other's, and has nothing of the head it does not grow on. whose: 0, 1, or -1 for both.
  const is = lerp3(shines(headLights, s.headTints, c.at), shines(headLights, s.headTintsB ?? s.headTints, c.at), whose < 0 ? smooth(-0.13, 0.13, s.turning.skin - mix(2.1, 0.25, s.turning.falls)) : whose);
  return own.map((v, k) => clamp(v * mix(1, Math.min(is[k] / Math.max(was[k], 0.02), 2.5), moody)));
}
/**
 * Which way what grows on his head stands now, and how it is bent: it swings after his head, the further out the more; so two
 * parts along one line stay together. loose: how easily (1 usual). flicker: how restless it is by itself, as a flame.
 * It turns round its foot, a little there and most of it further up: so a leaf lies over and never gets shorter or folds up.
 */
function swung(c, { flop = [0, 0, 0, 0], time = 0 }, i) {
  const to = unit(c.to);
  const [bx, by, bz] = c.bend ?? [0, 0, 0];
  const tip = [to[0] + bx, to[1] + by, to[2] + bz];
  const much = 1.7 * c.long * (c.loose ?? 1);
  const f = c.flicker ?? 0;
  const w = cross(unit(tip), [
    (flop[0] + to[2] * flop[3]) * much + f * drift(time * 5.1, i * 5 + 1),
    flop[1] * much,
    (flop[2] - to[0] * flop[3]) * much + f * 0.6 * drift(time * 4.3, i * 5 + 3),
  ]);
  const l = len(w);
  if (l < 1e-5) return [to, [bx, by, bz]];
  const far = 1.3 * Math.tanh(l / 1.3);
  const round = mul(w, 1 / l);
  const way = qrot(qaxis(round, far * 0.3), to);
  return [way, sub(qrot(qaxis(round, far), tip), way)];
}
const LOW = (h) => smooth(-0.02, 0.3, h) * (1 - smooth(0.42, 0.95, h));
/** A run of numbers, or of runs of numbers, part of the way to another. */
const blend = (a, b, k) =>
  typeof a === "number" ? mix(a, b, k) : Array.isArray(a) ? a.map((v, i) => blend(v, b[i], k)) : Object.fromEntries(Object.keys(a).map((n) => [n, blend(a[n], b[n], k)]));

/** The inverse of p = o + J (r - near), column-major: from the stage back to how he lies at rest. */
function undo(J, o, near) {
  const [a, b, c] = J;
  const x = cross(b, c);
  const y = cross(c, a);
  const z = cross(a, b);
  const k = 1 / dot(a, x);
  const t = [x, y, z].map((v, i) => near[i] - dot(v, o) * k);
  return [x[0] * k, y[0] * k, z[0] * k, 0, x[1] * k, y[1] * k, z[1] * k, 0, x[2] * k, y[2] * k, z[2] * k, 0, ...t, 1];
}

/** The larger of two, and nowhere a corner: `w` is how far off the one begins to give way to the other. */
const more = (a, b, w) => {
  const h = Math.max(w - Math.abs(a - b), 0) / w;
  return Math.max(a, b) + h * h * w * 0.25;
};

/** How far a place in his own space at rest is off his skin, and which way out is. */
function off(N, [x, y, z], all = false) {
  const { line, depth: cut, facets: f } = N;
  const zz = (z - N.belly * Math.exp(-(((y - N.bellyAt) / 0.5) ** 2)) * (z > 0 ? 1 : 0)) / cut;
  const round = Math.abs(f - 2) < 0.01;
  const r = Math.max(round ? Math.sqrt(x * x + zz * zz) : (Math.abs(x) ** f + Math.abs(zz) ** f) ** (1 / f), 1e-4);
  let best = 1e9;
  let mx = 0;
  let my = 1;
  let sign = 1;
  let sx = 0;
  let sy = 0;
  for (let i = 0; i < 40; i++) {
    const a = line[i];
    const b = line[i + 1];
    const ex = b[0] - a[0];
    const ey = b[1] - a[1];
    const wx = r - a[0];
    const wy = y - a[1];
    const k = clamp((wx * ex + wy * ey) / Math.max(ex * ex + ey * ey, 1e-9));
    const qx = wx - ex * k;
    const qy = wy - ey * k;
    const l = qx * qx + qy * qy;
    if (all) {
      const w = 1 / ((l + 5e-3) * (l + 5e-3));
      sx += w * qx;
      sy += w * qy;
    }
    if (l < best) {
      best = l;
      mx = qx;
      my = qy;
      sign = ex * wy - ey * wx > 0 ? -1 : 1;
    }
  }
  const l = Math.sqrt(best);
  // all: deep in him all of his skin has a say in which way is out, the nearer the more. The nearest alone would let that jump over from
  // one side of him to the other, and an arm with it.
  const deep = all && sign < 0 ? smooth(0, 0.08, l) : 0;
  const k = sign / Math.max(l, 1e-6);
  const s = (sign * deep) / Math.max(Math.hypot(sx, sy), 1e-9);
  const [ox, oy] = [mx * k * (1 - deep) + sx * s, my * k * (1 - deep) + sy * s];
  const [nx, nz] = round ? [x / r, zz / r] : [Math.sign(x) * (Math.abs(x) / r) ** (f - 1), Math.sign(zz) * (Math.abs(zz) / r) ** (f - 1)];
  return { d: l * sign, n: unit([nx * ox, oy, (nz * ox) / cut]) };
}

const CHECKS = 8; // in so many places along it an arm looks where his skin is
const PACES = 20; // and by so many its length is measured
const paces = new Float64Array(PACES + 1);
/**
 * The line of a whole arm: one curve from his shoulder `a` to his wrist `d`, past `b` and `c`, in ARM places at even distances. So it
 * bends like a hose, not like a hinge. Where it would run through him its two middle points give way, both together: it lies on him in one
 * sweep and has no hump anywhere. least(t): how far off his skin it has to stay, `t` of the way.
 */
function sweep(N, a, b, c, d, least) {
  b = [...b];
  c = [...c];
  for (let round = 0; round < 3; round++) {
    let bb = 0.02;
    let bc = 0;
    let cc = 0.02;
    const p = [0, 0, 0];
    const q = [0, 0, 0];
    for (let i = 1; i < CHECKS; i++) {
      const t = i / CHECKS;
      const v = 1 - t;
      const [ka, kb, kc, kd] = [v * v * v, 3 * v * v * t, 3 * v * t * t, t * t * t];
      const { d: far, n } = off(N, [0, 1, 2].map((j) => ka * a[j] + kb * b[j] + kc * c[j] + kd * d[j]), true);
      const need = least(t) - far;
      if (need <= 0) continue;
      const w = need / (need + 0.04);
      bb += w * kb * kb;
      bc += w * kb * kc;
      cc += w * kc * kc;
      for (let j = 0; j < 3; j++) {
        p[j] += w * kb * need * n[j];
        q[j] += w * kc * need * n[j];
      }
    }
    const k = 1 / (bb * cc - bc * bc);
    for (let j = 0; j < 3; j++) {
      b[j] += (cc * p[j] - bc * q[j]) * k;
      c[j] += (bb * q[j] - bc * p[j]) * k;
    }
  }
  const at = (t) => {
    const v = 1 - t;
    const [ka, kb, kc, kd] = [v * v * v, 3 * v * v * t, 3 * v * t * t, t * t * t];
    return [ka * a[0] + kb * b[0] + kc * c[0] + kd * d[0], ka * a[1] + kb * b[1] + kc * c[1] + kd * d[1], ka * a[2] + kb * b[2] + kc * c[2] + kd * d[2]];
  };
  let last = a;
  for (let i = 1; i <= PACES; i++) {
    const p = at(i / PACES);
    paces[i] = paces[i - 1] + len(sub(p, last));
    last = p;
  }
  const line = [];
  for (let i = 0, n = 0; i < ARM; i++) {
    const far = (paces[PACES] * i) / (ARM - 1);
    while (n < PACES - 1 && paces[n + 1] < far) n++;
    line.push(at((n + clamp((far - paces[n]) / Math.max(paces[n + 1] - paces[n], 1e-9))) / PACES));
  }
  return line;
}

/**
 * His outline for the graphics card, which works out from it how his arms run over into him: a few arcs, each [x, y, how bent it is]. They
 * are short where he bends and near his shoulder. Straight pieces would cut the corners there, and he would show them.
 */
function byTheBend(line, shoulder, fine = 600) {
  const P = Array.from({ length: fine + 1 }, (_, i) => line(i / fine));
  const way = (a, b) => Math.atan2(b[1] - a[1], b[0] - a[0]);
  const far = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);
  const sum = [0];
  for (let i = 1; i <= fine; i++) {
    const [a, b, c] = [P[Math.max(0, i - 6)], P[i], P[Math.min(fine, i + 6)]];
    const turn = Math.abs(way(b, c) - way(a, b));
    const bend = Math.min(turn, 2 * Math.PI - turn) / Math.max((far(a, b) + far(b, c)) / 2, 1e-6);
    sum.push(sum[i - 1] + far(P[i - 1], b) * Math.sqrt(bend + 0.12) * (0.3 + Math.exp(-(((b[1] - shoulder + 0.1) / 0.5) ** 2))));
  }
  const at = Array.from({ length: ARCS + 1 }, (_, k) => (k === ARCS ? fine : sum.findIndex((v) => v >= (k / ARCS) * sum[fine])));
  return at.map((j, k) => {
    const a = P[j];
    if (k === ARCS) return [...a, 0];
    // As bent as lies nearest to all that is between the two ends.
    const b = P[at[k + 1]];
    const l = Math.max(far(a, b), 1e-6);
    const [x, y] = [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
    let [top, all] = [0, 1e-9];
    for (let i = j + 1; i < at[k + 1]; i++) {
      const [u, v] = [P[i][0] - a[0], P[i][1] - a[1]];
      const on = u * x + v * y;
      const w = on * (l - on);
      top += (u * y - v * x) * w;
      all += w * w;
    }
    return [...a, top / all];
  });
}

/**
 * Where his head sits, as his skin knows it. top: the place on his skin right under his head. open: how far round it his skin
 * lies hidden under the head. hull: his head as an egg that holds all of it: half its width, how far it goes up and down from its
 * middle, half its depth, and how square it is. long: how far his skin can go down with his head before he is wide enough to
 * take it in. tube: 1 he is a stalk there, 0 he is flat. broad: how far it is to where he is widest.
 * fit: how much smaller than that egg his head is, by how high on it. meets: where his own skin meets his head when he sinks in.
 */
function seatOf({ build: { seat, head }, surface, skull }) {
  let ax = 0, az = 0, up = 0, low = 0;
  const all = [];
  for (let j = 0; j <= 20; j++) for (let i = 0; i < 20; i++) {
    const p = skull.at(i / 20, j / 20);
    all.push(p);
    ax = Math.max(ax, Math.abs(p[0]));
    az = Math.max(az, Math.abs(p[2]));
    up = Math.max(up, p[1]);
    low = Math.max(low, -p[1]);
  }
  // Two is round, four a block: the smallest egg that all of him fits in.
  const lies = all.map(([x, y, z]) => [x / ax, y / (y > 0 ? up : low), z / az]);
  let square = 0, most = 1, least = 1e9;
  for (let k = 0; k <= 1; k += 0.1) {
    let far = 1;
    for (const q of lies) far = Math.max(far, egg(q, k));
    const room = (4.2 + 2.3 * k) * far ** 3;
    if (room < least) [least, square, most] = [room, k, far];
  }
  [ax, up, low, az] = [ax * most, up * most, low * most, az * most];
  // Straight under the middle of his head, on his skin.
  let a = 0.6, b = 1;
  for (let i = 0; i < 24; i++) {
    const m = (a + b) / 2;
    if (surface.at(0, m)[2] > seat[2] && m > 0.6) a = m;
    else b = m;
  }
  const top = surface.at(0, b);
  top[0] = seat[0];
  // Where his skin comes out from under his head, all round it.
  const middle = [seat[0], seat[1] + head.h, seat[2]];
  let open = 0;
  for (let i = 0; i < 8; i++) {
    let last = 0.3 * ax;
    for (let v = 1; v > 0.55; v -= 0.006) {
      const p = surface.at(i / 8, v);
      if (egg([(p[0] - middle[0]) / ax, (p[1] - middle[1]) / (p[1] > middle[1] ? up : low), (p[2] - middle[2]) / az], square) < 1) last = Math.hypot(p[0] - top[0], p[1] - top[1], p[2] - top[2]);
    }
    open += last / 8;
  }
  // From above down: where he is first wide enough to take a head in.
  let v = 1;
  while (v > 0.4 && surface.line(v)[0] < 0.74 * ax) v -= 0.004;
  const [, high] = surface.line(v);
  // A short neck does not go in: it opens.
  const long = Math.max(0, seat[1] - high) * smooth(0.18, 0.5, seat[1] - high);
  // The round top that is left of a neck that has gone in: how far from `top` it begins, how wide he is there, how high it is in
  // the middle and how far it falls from there, and how full it has to be to run on into the rest of him without an edge.
  const from = v;
  while (v > 0.3 && surface.line(v)[0] < 1.5 * surface.line(from)[0]) v -= 0.004;
  const [[wide, foot], [w1, h1]] = [surface.line(v), surface.line(v + 0.02)];
  const fall = Math.max(0.02, top[1] - long - foot);
  const steep = Math.max(0.3, (h1 - foot) / Math.max(wide - w1, 1e-4));
  const dome = [Math.hypot(wide, top[1] - foot), wide, top[1] - long, fall];
  const full = clamp(0.5 - fall / (wide * steep), -0.45, 0.35);
  // Where in him there is room for all of his head, as high as it will go.
  const girth = (y) => {
    let r = 0;
    for (let i = 0; i < 40; i++) {
      const [[a, y0], [b, y1]] = [surface.line(i / 40), surface.line((i + 1) / 40)];
      if ((y - y0) * (y - y1) <= 0) r = Math.max(r, mix(a, b, clamp((y - y0) / (y1 - y0 || 1e-6))));
    }
    return r;
  };
  let room = 0, hollow = top[1] - long - 1.25 * up;
  for (let y = hollow; y > 1.05 * low; y -= 0.05) {
    const free = Math.min(girth(y - 0.75 * low), girth(y), girth(y + 0.6 * up));
    if (free > room + 0.004) [room, hollow] = [free, y];
    if (room > 1.12 * ax) break;
  }
  // How far from there it is to where he is widest: a hood ends there, or it would be a sack where he gets narrower again.
  let broad = 1;
  for (let v = 1; v > 0; v -= 0.01) if (surface.line(v)[0] > surface.line(broad)[0]) broad = v;
  const [, fore, front] = surface.at(0, broad);
  broad = Math.hypot(top[1] - fore, top[2] - front);
  // How much smaller than that egg his head really is, by how high on it: his skin lies on his head, not on the egg. A line through four heights.
  const real = FITS.map((c) => {
    let b = [0, 0];
    for (const u of [0, 0.25]) for (let i = 0, was = null; i <= 60; i++) {
      const p = skull.at(u, i / 60);
      const q = [p[0] / ax, p[1] / (p[1] > 0 ? up : low), p[2] / az];
      const l = egg(q, square);
      const now = [q[1] / l, l];
      if (was && was[0] <= c && now[0] > c) b = [b[0] + mix(was[1], now[1], (c - was[0]) / (now[0] - was[0])), b[1] + 1];
      was = now;
    }
    return b[1] ? b[0] / b[1] : 1;
  });
  const fit = through4(FITS, real);
  // How high on his head his own skin meets it, when he sinks in more and more (MEETS): in front lower than behind. That is where the rim
  // of a hood lies by itself: [how high at his sides, how much lower in front].
  const sunk = { top, dome, full, gone: long > 0 ? 1 : 0 };
  const [, peak] = nested(sunk, top)[0];
  const sides = [0, 0.5].map((u) => {
    const line = [];
    for (let v = 1; v > 0.2; v -= 0.01) line.push(nested(sunk, surface.at(u, v))[0]);
    return line;
  });
  const meets = MEETS.map((lies) => {
    const [[a, f], [b, r]] = sides.map((line) => {
      let c = -1, front = 0;
      for (const [x, y, z] of line) {
        const h = y - peak + lies * up;
        const q = [x / ax, h / (h > 0 ? up : low), (z - seat[2]) / az];
        const l = egg(q, square);
        if (l < 1) [c, front] = [q[1] / l, q[2] / l];
      }
      return [c, front];
    });
    const tilt = clamp((b - a) / Math.max(f - r, 0.3), 0, 0.8);
    return [a + tilt * f, tilt];
  });
  // Is he a stalk there, or is he flat? A stalk gets longer all the way down, and what is flat rises like a hill.
  let w = 1;
  while (w > 0.4 && Math.hypot(surface.line(w)[0], top[1] - surface.line(w)[1]) < open + 0.12 * surface.height) w -= 0.004;
  const tube = smooth(0.3, 0.95, (top[1] - surface.line(w)[1]) / (open + 0.12 * surface.height));
  return { top, open, hull: [ax, up, low, az, square], long, dome, full, tube, hollow, broad, fit, meets };
}
const FITS = [-0.75, -0.2, 0.4, 0.96];
const MEETS = [-0.6, -0.2, 0.2, 0.6, 1];
/** The numbers a, b, c, d of a + b x + c x x + d x x x, which goes through four places. */
function through4(X, Y) {
  const d = [...Y];
  for (let k = 1; k < 4; k++) for (let i = 3; i >= k; i--) d[i] = (d[i] - d[i - 1]) / (X[i] - X[i - k]);
  const p = [d[3], 0, 0, 0];
  for (let k = 2; k >= 0; k--) {
    for (let i = 3; i > 0; i--) p[i] = p[i - 1] - X[k] * p[i];
    p[0] = d[k] - X[k] * p[0];
  }
  return p;
}
/**
 * How high on his head (1 crown, 0 middle, -1 chin) the rim of the hood lies at his sides, and how much lower in front, when the top
 * of his skin lies at `lies`. The deeper he is in, the further it closes over him, and the more level it is. The last: how far it stands
 * above where his own skin would meet him: so far it has to run over into the rest of him.
 */
const rimOf = (meets, lies) => {
  const x = clamp((lies - MEETS[0]) / 0.4, 0, 3.999);
  const i = Math.floor(x);
  const t = clamp((lies + 0.35) / 1.3) ** 3;
  const at = mix(meets[i][0], meets[i + 1][0], x - i);
  // Once it has closed there is no rim any more, and he is round there as everywhere.
  return [at + (1.02 - at) * t + 5 * Math.max(0, lies - 0.95), mix(meets[i][1], meets[i + 1][1], x - i) * (1 - t), (1.02 - at) * t];
};
/** And right in front of him. */
const inFront = ([rim, tilt]) => rim - tilt * Math.sqrt(Math.max(0, 1 - rim * rim));
/** How far out of the middle of an egg a place is: 1 is on it. */
const egg = ([x, y, z], square) => {
  const [a, b, c] = [x * x, y * y, z * z];
  const round = Math.sqrt(a + b + c);
  return round + (Math.sqrt(Math.sqrt(a * a + b * b + c * c)) - round) * square;
};

/** How much of a long neck has gone in when his head has come down by `x` times its length: all of it goes along, and then no more. */
const goes = (x) => x / (1 + x ** 6) ** (1 / 6);
/** The place on his skin that is nearest to his shoulder. */
const overShoulder = (N, p) => {
  const { d, n } = off(N, p);
  return mad(p, n, -d);
};

/** What takes a while to find out about somebody: a few thousand places on him are tried for it. The same is done in core/body.c. */
export function found(form) {
  const { build, surface } = form;
  const { arms, body } = build;
  const { height } = surface;
  const skinOnly = { line: Array.from({ length: 41 }, (_, i) => surface.line(i / 40)), depth: body.depth, belly: body.belly ?? 0, bellyAt: body.bellyAt ?? 0.7, facets: body.facets ?? 2 };
  /** How deep in him his shoulder lies. */
  const deep = off(skinOnly, arms.shoulder).d;
  /** An arm that is part of his side, `t` of the way from his shoulder. */
  const lying = (t) => {
    // It lies over his side, from his shoulder to his hip, half sunk into him, and runs out into him at both ends.
    const y = mix(0.851, 0.185, t) * height;
    let a = 0;
    let b = 1;
    for (let i = 0; i < 16; i++) {
      const m = (a + b) / 2;
      if (surface.line(m)[1] < y) a = m;
      else b = m;
    }
    const { p, n } = surface.frame(0.2 - 0.034 * Math.sin((t * Math.PI) / 2), a);
    const r = (0.19 - 0.035 * t) * (arms.thick[0] / 0.205);
    const at = mad(p, n, -r * (1.04 - 0.62 * Math.sin(Math.PI * t ** 0.92) ** 1.25));
    return [...at, r, 0, at[0], at[2]];
  };
  const rests = arms.rest === "side" ? { line: Array.from({ length: ARM }, (_, i) => lying(i / (ARM - 1))), points: [-0.06, -1, 0.1, -0.06, -1, 0.1] } : hang(build, surface, ARM);
  return { line: skinOnly.line, few: byTheBend(surface.line, arms.shoulder[1]), nest: seatOf(form), deep, over: overShoulder(skinOnly, arms.shoulder), rest: rests.line, points: rests.points };
}
/** What of a form is only numbers, so that any two can be mixed. */
function numbersOf(form) {
  const { build, surface, skull } = form;
  const { arms, body, seat, eyes } = build;
  const lights = (list) => list.map((l) => l.slice(0, 5));
  return {
    height: surface.height, wide: surface.wide, facets: body.facets ?? 2, depth: body.depth, belly: body.belly ?? 0, bellyAt: body.bellyAt ?? 0.7,
    half: skull.half, seat, shoulder: arms.shoulder, upper: arms.upper, fore: arms.fore, thick: arms.thick, hand: arms.hand, side: arms.rest === "side" ? 1 : 0,
    ...(foundInC(build, GAP) ?? found(form)), // the same in C, where that can be had (core/body.c)
    hover: build.hover ?? 0,
    size: build.size ?? 1,
    rim: build.rim ?? 0,
    eyes: { size: eyes?.size ?? 1, apart: eyes?.apart ?? 0.5, y: eyes?.y ?? -0.02, wide: eyes?.wide ?? 1, high: eyes?.high ?? 1 },
    lights: lights(build.lights), headLights: lights(build.headLights),
  };
}
const known = new WeakMap();
/** How far out his arms are when they hang beside him, from his middle: for whoever has to leave room for him (app/frame.js). */
export const besideHim = (form) => Math.max(...numbers(form).rest.map(([x, , , r]) => x + r)) + 0.02 + 0.04 * form.build.arms.hand;
const numbers = (form) => known.get(form) ?? known.set(form, numbersOf(form)).get(form);

/**
 * How his skin goes along with his head: the same as in the shader (BODY in shaders.js), for what stands on him. `nested` is done
 * to him at rest, `seated` when he has given way (soft) and before he is put on the stage. n: what `nestle` found out.
 * A long neck goes down into him together with his head, until only the round top of him is left. Up and aside the skin at his
 * seat goes along, and less and less of it further down; what gets longer gets thinner. And when his head sinks in, his skin
 * lies round it like a hood up to a round rim, and what is above that rim is under his head.
 */
export const nested = ({ top, dome: [far, wide, high, fall], full, gone }, [x, y, z]) => {
  const m = Math.hypot(x - top[0], y - top[1], z - top[2]);
  if (gone <= 0 || m >= far) return [[x, y, z], m];
  const s = m / far;
  const k = gone * (1 - smooth(0.6, 1, s));
  const to = mix(1, (wide * s * (1 + full * (1 - s * s))) / Math.max(Math.hypot(x, z), 1e-4), k);
  return [[x * to, mix(y, high - fall * s * s, k), z * to], m];
};
export const seated = (n, m, p) => {
  if (n.hold <= 0 && m >= n.reach) return p;
  const { base, axis } = n;
  let d = sub(p, base);
  if (m < n.reach) {
    const t = clamp((m - n.open) / (n.reach - n.open));
    const e = 1 - t;
    d = mad(d, n.go, e * e * e * (1 + 3 * t * n.tube));
    d = mad(d, mad(d, axis, -dot(d, axis)), -n.thin * e * e);
  }
  if (n.hold > 0) {
    const { egg: [X, Y, Z], low, square, tilt, fold, fit: [f0, f1, f2, f3] } = n;
    const y = dot(d, Y);
    const q = [dot(d, X), y < 0 ? y * low : y, dot(d, Z)];
    const l = Math.max(egg(q, square), 1e-3);
    if (l < 5) {
      const c = q[1] / l;
      const rim = n.rim - (tilt * q[2]) / l;
      // Down to the rim, or to where his head is widest, he is as his head is there. From there he falls straight down as a sleeve does;
      // where he gets narrower again further down he does not, there he only holds his head.
      const from = Math.min(rim, 0);
      const under = c < from ? smooth(-0.8, 0.1, m - n.broad) : 1;
      const at = Math.max(c, from, -0.8);
      const fits = f0 + at * (f1 + at * (f2 + at * f3));
      // How much it runs over there: below him more than round his crown, or he would get a flat top.
      const soft_ = fold * (1 - 0.85 * smooth(-0.6, 0.4, c));
      let to = d;
      if (under > 0) {
        // At the rim his skin has no thickness: there is no step from his head to him. Further away it runs over into the rest of him.
        const deep = rim - c * Math.max(l, 1);
        const x = smooth(0, 0.7, deep);
        const lies = fits + 0.035 * x;
        const k = soft_ * x * (1 - smooth(0.5, 3.2, deep)) + 1e-3;
        const over = Math.max(k - Math.abs(l - lies), 0);
        // Above the rim it lies under his head; and right below his head, deep in him, nothing has to give way.
        const out = mix(Math.max(l, lies) + (over * over) / (4 * k), Math.min(l, 0.8), smooth(0, 0.22, c - rim) * (1 - smooth(1, 1.1, l)));
        to = mul(d, mix(1, out / l, under * (1 - smooth(0.86, 0.97, -c))));
      }
      if (under < 1) {
        const deep = rim - q[1];
        const x = smooth(0, 0.7, deep);
        const f = from * from;
        const lies = fits * mix(Math.sqrt(1 - f), Math.sqrt(Math.sqrt(1 - f * f)), square) + 0.035 * x;
        const r = Math.max(egg([q[0], 0, q[2]], square), 1e-3);
        const k = soft_ * x * (1 - smooth(0.5, 3.2, deep)) + 1e-3;
        const over = Math.max(k - Math.abs(r - lies), 0);
        const wide = (Math.max(r, lies) + (over * over) / (4 * k)) / r - 1;
        to = mad(to, mad(d, Y, -y / dot(Y, Y)), wide * (1 - under));
      }
      d = add(mul(d, 1 - n.hold), mul(to, n.hold));
    }
  }
  return add(base, d);
};

export function createRig(name) {
  let form = formOf(name);
  let next = null;
  const cairn = numbers(formOf("cairn"));
  /** His measures now. While he turns into someone else they are on their way: his body first, then his arms and his head. */
  let now = numbers(form);
  const U = new Float32Array(SIZE);
  const put = (key, values, i = 0) => U.set(values, slots[key] + i * 4);
  const m = new Float32Array(16);

  /** The same give as in the shader (BODY in shaders.js), for what has to stand on him. */
  function soft(s, P) {
    const { height } = now;
    let [x, y, z] = P;
    const h = y / height;
    const w = 1 / Math.sqrt(Math.max(s.squash, 0.3));
    const chest = Math.exp(-(((h - 0.7) / 0.27) ** 2));
    const low = LOW(h);
    const spread = (1 + (w - 1) * mix(1.4, 0.62, clamp(h))) * (1 + s.breath * chest);
    x *= spread;
    z *= spread;
    y = y * s.squash + s.breath * 0.3 * height * smooth(0.3, 1, h);
    const front = 0.62 + 0.38 * smooth(-0.6, 0.9, z);
    x += s.belly[0] * low * front;
    y += s.belly[1] * low * front;
    z += s.belly[2] * low * front;
    x *= 1 + s.wide * low;
    z *= 1 + s.wide * low;
    x += s.sway * Math.sin(clamp(h) * Math.PI * 1.5) * (1 - 0.35 * h);
    const t = s.twist * h * h;
    const c = Math.cos(t);
    const n = Math.sin(t);
    [x, z] = [c * x + n * z, -n * x + c * z];
    const l = Math.hypot(...s.bend);
    if (l > 1e-4) {
      const d = [s.bend[0] / l, s.bend[1] / l];
      const a = l * Math.max(h, 0);
      const q = x * d[0] + z * d[1];
      const out = (a > 1e-3 ? (1 - Math.cos(a)) / a : a / 2) * y + q * Math.cos(a);
      const yy = (a > 1e-3 ? Math.sin(a) / a : 1) * y - q * Math.sin(a);
      x += d[0] * (out - q);
      z += d[1] * (out - q);
      y = yy;
    }
    return [x, y, z];
  }

  /** Where his head is against where it sits, and what that does to the skin round it (`nested`, `seated`). */
  const nest = { on: false, top: [0, 0, 0], dome: [1, 1, 1, 1], full: 0, gone: 0, open: 0, reach: 1, tube: 0, go: [0, 0, 0], thin: 0, base: [0, 0, 0], axis: [0, 1, 0], egg: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], in: 0, low: 1, broad: 9, square: 0, hold: 0, rim: -1, tilt: 0, fold: 0.9, fit: [1, 0, 0, 0] };
  function nestle(s, seat, axis, base, hs, turn) {
    const n = nest;
    const { height, half: [, hh], nest: own } = now;
    const { long, hull: [ax, up_, low, az, square] } = own;
    n.top = own.top;
    n.dome = own.dome;
    n.full = own.full;
    n.open = own.open;
    n.tube = own.tube;
    n.reach = own.open + 0.35 * height;
    n.axis = axis;
    n.base = base;
    const off = [0, 1, 2].map((i) => base[i] - seat[i] - axis[i] * hh * hs);
    const up = dot(off, axis);
    const aside = mad(off, axis, -up);
    // How far it is in him: deep down it can go where it likes, and pushes his sides out, but not the top of him.
    const in_ = smooth(0.35, 1.3, -up / hh);
    // Too far up or aside it is not on him any more, and his skin lets go of it.
    const near = (1 - smooth(1.12, 1.6, Math.hypot(Math.max(up, 0), len(aside) * (1 - in_)) / hh)) * (1 - smooth(0, 0.4, s.only));
    n.on = near > 0;
    if (!n.on) {
      // Nothing to do, whoever he is and wherever his head may be.
      put("uTop", [...n.top, 0]);
      put("uIn", [0, 0, 0, 0]);
      put("uDomeB", [0, 0, 0, n.tube]);
      put("uHood", [0, 0, 0, 0]);
      return;
    }
    // Down: a long neck goes in first, then his skin gives a little, and then his head goes through.
    const down = Math.max(0, -up) * near;
    // But only as far as it is a neck: one of almost no length would be there and gone with every breath, and the skin round it with it.
    n.gone = long > 0 ? goes(down / long) * smooth(0.02, 0.16, long) : 0;
    const left = down - n.gone * long;
    const gives = 0.08 * (1 - Math.exp(-left / 0.08)) * (1 - smooth(0.4, 1.3, left / hh));
    // On a broad back it slides further aside than his skin goes.
    const far = len(aside) / (0.75 * ax);
    n.go = add(mul(axis, up > 0 ? up * near : -gives), mul(aside, (near * (1 - in_)) / Math.cbrt(1 + far ** 3)));
    n.thin = up > 0 ? near * 0.5 * (1 - 1 / Math.sqrt(1 + (3 * up) / (n.reach - n.open))) : 0;
    n.hold = near * smooth(0, 0.12 * hh, left - gives);
    n.in = near * smooth(0, 0.3 * hh, left - gives); // from then on it does not press on him any more
    // How high the top of his skin lies on his head: 1 at his crown, 0 at his middle. That is how far the hood has closed.
    const lies = dot(sub(add(soft(s, nested(n, own.top)[0]), n.go), base), axis) / (up_ * hs);
    const [rim, tilt, stands] = rimOf(own.meets, lies);
    n.rim = rim;
    n.tilt = tilt;
    n.fold = 0.6 * smooth(0, 0.5, stands);
    // Only when his skin lies on his head all round, his head ends at the rim. Before that it is simply seen where it is in front.
    const ends = smooth(0.12 * hh, 0.3 * hh, left - gives);
    // His head as an egg that lies as he holds it.
    n.egg = [[Math.sqrt(hs) / ax, 0, 0], [0, 1 / (up_ * hs), 0], [0, 0, Math.sqrt(hs) / az]].map((v) => qrot(turn, v));
    n.low = up_ / low;
    // Until then his skin lies a little under his head, or the two would be in the same place.
    n.fit = [own.fit[0] - 0.04 * (1 - ends), own.fit[1], own.fit[2], own.fit[3]];
    n.broad = own.broad;
    n.square = square;
    put("uTop", [...n.top, n.reach]);
    put("uGo", [...n.go, n.thin]);
    put("uIn", [...n.base, n.hold]);
    put("uAxis", [...axis, square]);
    n.egg.forEach((v, i) => put("uEgg", [...v, [n.broad, n.fold, n.low][i]], i));
    put("uHood", [n.rim, n.tilt, near * ends, 0]);
    // The same line for his head, in halves of him: how high, how much lower in front, and how much of a half his own ones are.
    const [f0, f1, f2, f3] = own.fit;
    const c = clamp(n.rim, -1, 1);
    put("uRim", [n.rim * (f0 + c * (f1 + c * (f2 + c * f3))), (n.tilt * now.half[2]) / az, hh / up_, hh / low]);
    put("uFit", n.fit);
    put("uDome", n.dome);
    put("uDomeB", [n.full, n.gone, n.open, n.tube]);
  }
  /** Where a place on his skin is now, his head and all. */
  const onSkin = (s, P) => {
    if (!nest.on) return soft(s, P);
    const [p, m] = nested(nest, P);
    return seated(nest, m, soft(s, p));
  };

  const stand = (s) => qmul(qturn(s.turn, 0, 0), qturn(0, -s.pitch, s.tilt));
  /** From his own space, as bent and leaning as he is now, to the stage. */
  const onto = (s, q, p) => add(mul(qrot(q, p), s.size), s.at);

  /** Half his width at a height, whoever's measures these are. */
  const girthAt = ({ line }, y) => {
    let r = 0;
    for (let i = 0; i < 40; i++) {
      const [ax, ay] = line[i];
      const [bx, by] = line[i + 1];
      if ((y - ay) * (y - by) <= 0) r = Math.max(r, mix(ax, bx, clamp((y - ay) / (by - ay || 1e-6))));
    }
    return r;
  };
  const bulge = (N, y) => N.belly * Math.exp(-(((y - N.bellyAt) / 0.5) ** 2));
  /**
   * Where a hand of Cairn's at `p` is on him. A hand on a hip or before a chest belongs to the skin, not to the shoulder: as far
   * round him and as far off him as it was. `far`: where it would be counted from his shoulder, for a hand that reaches out.
   */
  const onto_ = ([x, y, z], far, fit) => {
    const at = (z - bulge(cairn, y) * (z > 0 ? 1 : 0)) / cairn.depth;
    const l = Math.max(Math.hypot(x, at), 1e-4);
    const free = l - girthAt(cairn, y);
    // Above his shoulders there is less and less of him to be close to: or it would jump where his body ends.
    // While he turns into somebody else his shoulders are later than his body: there may be no body then where they still are.
    const close = (1 - smooth(0.25, 0.8, free)) * (1 - smooth(1.5, 1.9, y)) * (1 - smooth(0, 0.3, apart));
    if (close <= 0) return far;
    const r = Math.max(girthAt(now, far[1]) + free * fit, 0);
    return lerp3(far, [(x / l) * r, far[1], (at / l) * r * now.depth + bulge(now, far[1]) * (z > 0 ? 1 : 0)], close);
  };
  /** That place, but at least `least` off his skin. It gives way before it has to: nothing that comes near him is stopped at once. */
  const away = (p, least) => {
    // Out of him where all of his skin says it is: the nearest alone is on another side of him from one picture to the next.
    const { d, n } = off(now, p, true);
    const push = more(least - d, 0, 0.12);
    return push > 0 ? mad(p, n, push) : p;
  };

  const BENT = 0.8; // so far he can reach with his arm as long as it is, as a share of all of it; from there it begins to give
  const FULL = 0.985; // and quite straight it never gets
  /**
   * Shoulder, elbow, wrist: how far each part turns to reach, and how much he stretches for it. The straighter his arm the more it
   * stretches, little by little: his elbow never snaps through.
   */
  function reach(from, to, pole, long = 1, stretch = 1.35) {
    const a = now.upper * long;
    const b = now.fore * long;
    const way = sub(to, from);
    const d = Math.max(len(way), 1e-5);
    const far = d / (a + b);
    const straight = far < BENT ? far : BENT + (FULL - BENT) * (1 - Math.exp((BENT - far) / (FULL - BENT)));
    const k = -more(-far / straight, -stretch, 0.12);
    const A = a * k;
    const B = b * k;
    const D = more(Math.min(d, straight * (A + B)), Math.abs(A - B) + 0.02, 0.04);
    const dir = mul(way, 1 / d);
    const x = (D * D + A * A - B * B) / (2 * D);
    const y = Math.sqrt(Math.max(A * A - x * x, 0));
    // Where his arm goes the way his elbow should, that elbow drops, as it would by itself.
    const down = [0.3, -1, -0.3];
    const flat = sub(pole, mul(dir, dot(pole, dir)));
    const side = unit(mad(flat, sub(down, mul(dir, dot(down, dir))), 0.3 * (1 - smooth(0.1, 0.6, len(flat)))));
    return { elbow: add(mad(from, dir, x), mul(side, y)), wrist: mad(from, dir, D), k };
  }

  /** How far round his body, his arms and his head have come in turning into someone else: 0 to 1 each. */
  let apart = 0; // and how much further his body is with that than his arms
  function mixed(edge) {
    apart = 0;
    if (!next) return (now = numbers(form));
    const A = numbers(form);
    const B = numbers(next);
    const body = smooth(0.1, 2.3, edge);
    const limb = smooth(1.2, 2.9, edge);
    const top = smooth(1.0, 2.5, edge);
    apart = body - limb;
    now = blend(A, B, body);
    for (const k of ["shoulder", "over", "upper", "fore", "thick", "hand", "side", "rest", "points", "deep"]) now[k] = blend(A[k], B[k], limb);
    for (const k of ["half", "headLights", "eyes"]) now[k] = blend(A[k], B[k], top);
    return now;
  }

  // The same in C, where that can be had (core/rig.c). It has to be told who he is, whenever that changes.
  const inC = rigInC({ cairn, gap: GAP, soft: SOFT, flow: FLOW, rest: REST, easy: EASY });
  const whose = (f) => ({ numbers: numbers(f), build: f.build, pattern: patternOf(f), foot: footOf(f) });
  const tell = () => inC?.be(whose(form), next && whose(next), form.name === "cairn" && !next);
  tell();
  /** Everything the card has to know of him, and what others want to know (`out`). What is changed in here has to be changed in core/rig.c as well. */
  function measure(s, cam, screen) {
    mixed(s.turning.skin);
    if (inC && s.headTints) return inC.measure(s, cam, screen);
    const { height, half, seat: place } = now;
    const fit = (now.upper + now.fore) / (cairn.upper + cairn.fore);
    const q = stand(s);
    matrix(q, s.at, [s.size, s.size, s.size], m);
    put("uVP", cam.vp);
    put("uEye", [...cam.eye, s.time ?? 0]);
    put("uRoot", m);
    put("uSoft", [s.squash, s.breath, s.twist, s.sway]);
    put("uBend", [s.bend[0], s.bend[1], now.thick[0] / cairn.thick[0], height]);
    put("uBelly", [...s.belly, s.wide]);
    put("uCut", [now.depth, fit, now.wide / cairn.wide, s.only]);
    put("uForm", [numbers(form).height, next ? 1 : 0, s.size, now.facets]);
    now.few.forEach(([x, y, bent], i) => {
      const [u, v] = now.few[i + 1] ?? [x, y + 1];
      put("uLine", [x, y, 1 / Math.max(Math.hypot(u - x, v - y), 1e-5), bent], i);
    });
    put("uFront", [now.belly, now.bellyAt, 0, 0]);

    // His head is a pebble on a boulder: it has no neck to hinge on, it rolls on its seat.
    const seat = soft(s, place);
    const above = soft(s, [place[0], place[1] + 0.05, place[2]]);
    const axis = unit(sub(above, seat));
    const lean = qturn(0, -Math.atan2(axis[2], axis[1]), Math.atan2(axis[0], axis[1]));
    const turn = qmul(lean, qturn(s.head.yaw, s.head.pitch, s.head.roll));
    const hs = s.head.squash;
    const [, hh] = half;
    // Tilted by an angle, it has rolled that far over what it lies on.
    const roll = [s.head.roll * hh * 0.85, -Math.abs(s.head.roll) * 0.03 - Math.abs(s.head.pitch) * 0.02, -s.head.pitch * hh * 0.7];
    const base = add(add(add(seat, mul(axis, hh * hs)), qrot(lean, roll)), s.head.at);
    const headAt = onto(s, q, base);
    const headTurn = qmul(q, turn);
    const wide = 1 / Math.sqrt(hs);
    matrix(headTurn, headAt, [wide * s.size, hs * s.size, wide * s.size], m);
    put("uHead", m);
    put("uHeadBall", [...headAt, ((half[0] + half[1] + half[2]) / 3) * s.size]);
    put("uHalf", [...half, 0]);
    nestle(s, seat, axis, base, hs, turn);
    // How a place near his face goes along with it: both in his own space, before his body bends.
    const face0 = [place[0], place[1] + hh, place[2]];
    const facing = qturn(s.head.yaw, s.head.pitch, s.head.roll);
    const rolled = add(roll, s.head.at);
    const withHead = (p) => add(add(qrot(facing, sub(p, face0)), face0), rolled);
    // What it lies on gives way under it. In him it lies on nothing.
    const under = (half[0] ** 2 / hh) * 0.72 * (nest.on ? 1 - nest.in : 1);
    const load = [...mad(headAt, qrot(q, axis), (under - hh * hs) * s.size), under * 0.96 * s.size * (1 - s.only)];

    const f = s.face;
    const { eyes } = now;
    put("uFace", [f.cheek, f.there, 0, f.y + eyes.y]);
    put("uGaze", [f.gazeX * 0.3, f.gazeY * 0.24, f.glow, eyes.apart]);
    for (const k of ["L", "R"]) {
      const e = f[k];
      put(`uLid${k}`, [e.open, e.upper, e.lower, e.slant]);
      put(`uForm${k}`, [e.w * eyes.size * eyes.wide, e.h * eyes.size * eyes.high, e.bend, e.square]);
    }

    const heart = onto(s, q, soft(s, [0, height * 0.64, 0.3 * now.wide]));
    put("uHeart", [...heart, s.heart]);
    const own = { ...skin, ...s.skin };
    put("uLook", [s.light, own.rim, s.aura, s.night]);
    put("uMist", [s.sunk ?? 0, own.feet * Math.min(1, height / 1.95), 0, now.rim]);
    put("uSkin", [own.sharp, own.fade, own.glow, 0]);
    put("uTurn", [s.turning.skin, s.turning.swell, s.turning.skin + 0.23, s.turning.light]);
    put("uTurnB", [s.turning.seed, s.turning.ragged, s.turning.whole, s.turning.falls]);
    const girth = now.wide / cairn.wide;
    put("uChest", [...onto(s, q, soft(s, [0, height * 0.66, 0])), 0.8 * girth * (1 + s.breath * 0.6) * s.size * (1 - s.only)]);
    put("uBellyBall", [...onto(s, q, soft(s, [0, height * 0.41, 0.02])), (0.9 * girth * s.size * (1 - s.only)) / Math.sqrt(s.squash)]);
    put("uScreen", [screen[0], screen[1], cam.f, Math.max(1.1, screen[1] * 0.0021)]);

    // The lights inside: they hang in him, and come after when he moves.
    now.lights.forEach(([x, y, z, wide_, power], i) => {
      const lag = 0.6 + 0.5 * ((i * 0.37) % 1);
      const p = onto(s, q, soft(s, [x + s.slosh[0] * lag, y + s.slosh[1] * lag, z + s.slosh[2] * lag]));
      put("uLamp", [...p, power], i);
      put("uTint", [...(s.tints?.[i] ?? [1, 1, 1]), 0.5 / (wide_ * s.size) ** 2], i);
      put("uTintB", [...(s.tintsB?.[i] ?? s.tints?.[i] ?? [1, 1, 1]), 0], i);
    });
    now.headLights.forEach(([x, y, z, wide_, power], i) => {
      put("uHLamp", [x, y, z, power], i);
      put("uHTint", [...(s.headTints?.[i] ?? [1, 1, 1]), 0.5 / wide_ ** 2], i);
      put("uHTintB", [...(s.headTintsB?.[i] ?? s.headTints?.[i] ?? [1, 1, 1]), 0], i);
    });
    const after = next ?? form;
    const [a, b] = [numbers(form), numbers(after)];
    put("uPat", [...patternOf(form), ...patternOf(after)]);
    put("uDims", [1 / a.wide, 1 / a.height, 1 / b.wide, 1 / b.height]);
    put("uFoot", [footOf(form), footOf(after), 0, 0]);
    for (let i = 0; i < now.lights.length; i++) {
      put("uTwo", s.two?.[i] ?? s.tints?.[i] ?? [1, 1, 1], i);
      put("uTwoB", s.twoB?.[i] ?? s.tintsB?.[i] ?? s.tints?.[i] ?? [1, 1, 1], i);
    }
    for (let i = 0; i < now.headLights.length; i++) {
      put("uHTwo", s.headTwo?.[i] ?? s.headTints?.[i] ?? [1, 1, 1], i);
      put("uHTwoB", s.headTwoB?.[i] ?? s.headTintsB?.[i] ?? s.headTints?.[i] ?? [1, 1, 1], i);
    }
    // What grows on his head. While he turns into someone else his own goes in, and the other's comes out.
    const top = mix(1.55, 0.25, s.turning.falls); // so far it has come when it is there
    const over = next && s.turning.skin > top;
    const { crown = [] } = (over ? next : form).build;
    const up = s.crown * (next ? smooth(0.05, 0.6, Math.abs(s.turning.skin - top)) : 1);
    const tips = [];
    for (let i = 0; i < CROWN; i++) {
      const c = crown[i];
      const out = c ? up : 0;
      if (!c || out <= 0.01) {
        put("uCrown", [0, 1, 0, -1], i * 4);
        continue;
      }
      const [way, bend] = swung(c, s, i);
      const long = c.long * out * (1 + 0.5 * (c.flicker ?? 0) * drift((s.time ?? 0) * 7, i * 3));
      // What sits on the end of another goes wherever that end goes, and stands the way it points. low: how far it is sunk into it.
      const on = tips[c.on];
      const root = on ? mad(on.at, way, -(c.low ?? 0) * long).map((v, k) => v / half[k]) : c.at;
      const from = on ? on.at : c.at.map((v, k) => v * half[k]);
      tips[i] = { at: add(from, mul(add(way, bend), long)) };
      put("uCrown", [...root, { horn: 0, leaf: 1, ball: 2, orb: 3 }[c.kind ?? "horn"] + (on || s.thin > 0.5 ? 4 : 0)], i * 4); // drawn out to a thread it is all of one colour
      put("uCrown", [...way, long], i * 4 + 1);
      put("uCrown", [...bend, c.wide * Math.sqrt(out) * (1 - 0.93 * (s.thin ?? 0))], i * 4 + 2);
      put("uCrown", [...tintOf(c, s, (over ? next : form).build, next ? (over ? 1 : 0) : -1), c.flat ?? 1], i * 4 + 3);
    }

    // While he is drawn up into his head, a place on his arm goes where the skin beside it goes (placed in shaders.js): `h` is how
    // high on him it is. And it lies in him until all the rest is there: so his arms swell out of his sides, as clay does, and
    // never hang from his neck.
    const into = [headAt[0], headAt[1] - ((half[0] + half[1] + half[2]) / 10) * s.size, headAt[2]];
    const hid = Math.max(s.only, s.bare ?? 0); // so far his arms are still in him
    const within = 1 - 0.26 * smooth(0, 0.4, hid);
    const hand = 1 - smooth(0.1, 0.58, hid); // how large his hand is by then, and with it the end of his arm: one never sticks out of the other
    const drawnUp = (at, h) => {
      const e = smooth(0, 1, hid * 2.1 - 1.1 * (1 - clamp(h)));
      const off = (1 - e) * within * (1 - clamp(hid * 1.6) * (1 - e) * 0.35);
      return [mix(headAt[0], at[0], off), mix(at[1], into[1], e), mix(headAt[2], at[2], off)];
    };
    const out = { head: headAt, headTurn, heart, hands: [], shoulders: [], root: q, soft: (p) => onto(s, q, soft(s, p)), fit, half: half.map((v) => v * s.size) };
    const melts = [0, 0, 0, 0];
    // How wide the slit beside a hanging arm is at its widest. In a small picture it is still some pixels, or it would be lost.
    const fine_ = (cam.f * screen[1] * s.size) / 25.6; // pixels of the canvas to one of his units
    const slit = clamp(2.6 / fine_, GAP, 0.07) * (own.sides / skin.sides) - GAP;
    for (const side of [0, 1]) {
      const d = side * 2 - 1;
      const arm = s.arms[side];
      const idle = clamp(arm.rest);
      // Lying in his side it is part of him, and hanging beside him it never is.
      const melt = idle * now.side;
      melts[side] = melt;
      melts[side + 2] = idle * (1 - smooth(0.02, 0.3, hid)); // the white line comes when all of him is there
      const flip = ([x, y, z]) => [x * d, y, z];
      const there = (p) => onto(s, q, soft(s, flip(p)));
      // When his head pulls at his skin, or is in him, his shoulder goes along with the skin over it, and the arm from there.
      const skin_ = flip(now.over);
      const drawn = nest.on ? sub(onSkin(s, skin_), soft(s, skin_)) : [0, 0, 0];
      const R0 = now.shoulder;
      const R = [R0[0], R0[1] + arm.lift * fit, R0[2]];
      // From Cairn's measures to his: close to his body the same place on his own skin, further off the same way from his
      // shoulder, or the same place on his face.
      const straight = (p) => add(R0, mul(sub(p, cairn.shoulder), fit));
      const fitted = (p) => onto_(p, straight(p), fit);
      // And the nearer it is to where it hangs when it does nothing, the more it is where his own hand hangs.
      const home = 1 - smooth(0, 1.1, len(sub(arm.at, REST)));
      // Who trails off to one side has one arm lying there otherwise than the other (hang.js).
      const [hx, hy, hz, , , ox, oz] = now.rest[ARM - 1];
      const close = home > 0 ? mad(fitted(arm.at), sub(side ? [hx, hy, hz] : [ox, hy, oz], fitted(REST)), home) : fitted(arm.at);
      const mine = arm.free > 0 ? lerp3(close, straight(arm.at), arm.free) : close;
      const onHead = [0, 1, 2].map((j) => place[j] + (j === 1 ? hh : 0) + ((arm.at[j] - cairn.seat[j] - (j === 1 ? cairn.half[1] : 0)) / cairn.half[j]) * half[j]);
      const wanted = arm.head > 0 ? lerp3(mine, onHead, form.name === "cairn" && !next ? 0 : arm.head) : mine;
      // A hand on his face goes along with his face.
      const free_ = arm.head > 0 ? lerp3(wanted, flip(withHead(flip(wanted))), arm.head) : wanted;
      // Where he holds somebody his wrist is there, whatever the pose says.
      const near = arm.tied > 0 ? lerp3(free_, arm.to, arm.tied) : free_;
      const turned = (v) => (arm.head > 0 ? lerp3(v, flip(qrot(facing, flip(v))), arm.head) : v);
      const { elbow, wrist, k } = reach(R, away(near, 0.13 * fit * (1 - idle)), unit(arm.elbow), mix(arm.reach, 1, idle * (1 - now.side)), mix(1.35, 1.8, smooth(0, 1, arm.head)));
      // Hanging, his mitt points where its weight takes it. The end of his arm goes some of the way with it, so there is no edge at his wrist.
      const aim = unit(lerp3(turned(arm.aim), side ? now.points : now.points.slice(3), idle));
      const T = now.thick;
      const slim = 1 / Math.sqrt(k);
      const fore = sub(elbow, wrist);
      const bow = mul(arm.whip, fit * (1 - idle));
      const c1 = add(add(lerp3(R, elbow, 0.85), [0.05 * fit * (1 - idle), -0.012, 0]), bow);
      const c2 = add(add(wrist, mul(lerp3(fore, mul(aim, -len(fore)), FLOW), 0.7)), mul(bow, 0.6));
      // When his shoulder goes up his arm still begins deep in him: or it would stand on his body like a strap.
      const root = [R[0], R[1] - 0.8 * arm.lift * fit, R[2]];
      const free = idle < 1 ? sweep(now, root, c1, c2, wrist, (t) => mix(now.deep, along(T, t) * 0.8, smooth(0, 0.45, t))) : null;
      // A closed hand is as wide as the end of its arm, one skin with it and no ball on a stick; and nearly so is one that points down.
      const shut = arm.digits[0][3];
      // Down is where the floor is: who turns over in the air has no hand that hangs there, though it points to his own feet.
      const down = (1 - shut) * smooth(0.6, 0.92, -aim[1]) * smooth(-0.2, 0.3, -qrot(q, flip(aim))[1]);
      const cuff = 0.172 * now.hand * smooth(0, 1, Math.max(shut, 0.8 * down));
      const line = [];
      for (let i = 0; i < ARM; i++) {
        const t = i / (ARM - 1);
        const [lx, ly, lz, lr, open, ox, oz] = now.rest[i];
        const lies = [(side ? lx : ox) + slit * open, ly + arm.lift * fit * (1 - t) * mix(0.2, 1, smooth(0, 0.3, t)), side ? lz : oz];
        const at = onto(s, q, mad(soft(s, flip(free ? lerp3(free[i], lies, idle) : lies)), drawn, (1 - t) ** 3));
        const r = mix(more(along(T, t) * mix(1, slim, Math.sin(t * Math.PI)), cuff * smooth(0.5, 1, t), 0.03), lr, idle) * s.size;
        line.push(hid > 0 ? [...drawnUp(at, (free ? mix(free[i][1], ly, idle) : ly) / height), r * mix(1 - smooth(0.1, 0.8, hid), hand, t)] : [...at, r]);
      }
      const S = line[0].slice(0, 3);
      const W = line[ARM - 1].slice(0, 3);
      let last = null;
      for (let i = 0; i < ARM; i++) {
        const g = unit(sub(line[Math.min(ARM - 1, i + 1)], line[Math.max(0, i - 1)]));
        put("uArm", line[i], side * ARM + i);
        // The skin does not twist along the way.
        const from = last ?? unit(cross(g, Math.abs(g[1]) > 0.8 ? [0, 0, 1] : [0, 1, 0]));
        last = unit(sub(from, mul(g, dot(from, g))));
        put("uArmX", [...last, 0], side * ARM + i);
      }
      // How his skin lies round this shoulder now, and so the way back to how it lay at rest.
      const by = [R0[0] * d * 1.12, R0[1], R0[2]];
      const o = onto(s, q, soft(s, by));
      const J = [0, 1, 2].map((i) => mul(sub(onto(s, q, soft(s, by.map((v, n) => (n === i ? v + 0.05 : v)))), o), 20));
      put(side ? "uBackR" : "uBackL", undo(J, onto(s, q, add(soft(s, by), drawn)), by));
      const point = unit(sub(there(mad(wrist, aim, 0.1)), there(wrist)));
      const face = sub(there(mad(wrist, unit(turned(arm.palm)), 0.1)), there(wrist));
      const palm = unit(sub(face, mul(point, dot(face, point))));
      const thumb = mul(cross(point, palm), side ? -1 : 1);
      // Melted into his side the arm just ends round; the mitt comes out as it comes loose.
      const z = Math.max(1e-3, now.hand * arm.grown * s.size * mix(1, 0.12, smooth(0.15, 0.95, melt)) * hand);
      put(side ? "uHandR" : "uHandL", [...mul(thumb, z), 0, ...mul(point, z), 0, ...mul(palm, z), 0, ...W, 1]);
      // The end of his arm as the hand sees it: his mitt grows out of that, and goes on where the arm was going.
      // One that has nearly gone into him is too small for that: measured by itself the arm would be a mile long, and between two pictures
      // that would be seen, as a line across them.
      const own_ = Math.max(z, 0.03);
      const inHand = (v) => [dot(v, thumb) / own_, dot(v, point) / own_, dot(v, palm) / own_];
      const pace = Math.max(len(sub(line[7], line[6])), 1e-4); // from each place along his arm to the next
      const back = clamp(ARM - 1 - (SLEEVE.long * z) / pace, 1, ARM - 1.001);
      const [b0, b1] = [line[Math.floor(back)], line[Math.floor(back) + 1]];
      const behind = inHand(sub(lerp3(b0, b1, back % 1), W));
      const thick = [line[ARM - 1][3], mix(b0[3], b1[3], back % 1)].map((r) => r / own_);
      const came = unit(inHand(sub(line[ARM - 1], line[ARM - 2])));
      // A hand that hangs free is a mitt at ease, not a fist.
      // So nearly is one that points down beside him; and from the side of its thumb a mitt is a mitt, and not a finger on a stick.
      const loose = 1 - (1 - down) * (1 - 0.8 * (1 - shut) * smooth(0.6, 0.95, thumb[2]));
      const ease_ = (idle + (1 - idle) * loose) * (1 - now.side);
      const digits = ease_ > 0 ? blend(arm.digits, EASY, ease_) : arm.digits;
      const mitt = joints(digits);
      // One curve from where the arm ends to the tip. When his wrist is bent it takes the whole of him along a little.
      const by_ = mul(sub(unit(add(came, [0, 1.0001, 0])), [0, 1, 0]), mitt.long * 0.35);
      const [from, to, tip] = [mul(came, mitt.long), mul([0, ...mitt.way], mitt.long), add([0, ...mitt.tip], by_)];
      const at_ = side * 7;
      put("uDigit", [...from, thick[0]], at_);
      put("uDigit", [0, 1, 2].map((i) => 3 * tip[i] - 2 * from[i] - to[i]).concat((thick[1] - thick[0]) / SLEEVE.long), at_ + 1);
      put("uDigit", [0, 1, 2].map((i) => from[i] + to[i] - 2 * tip[i]).concat(digits[0][3] ?? 0), at_ + 2);
      put("uDigit", [...mul(add(behind, mul(came, SLEEVE.long)), 2 / SLEEVE.long ** 2), 0], at_ + 3);
      put("uDigit", [...mitt.thumb[0], mix(WEB, SOFT, ease_)], at_ + 4);
      put("uDigit", [...mitt.thumb[1], (1.08 * z) / (pace * (ARM - 1))], at_ + 5);
      put("uDigit", [...mitt.thumb[2], FREE * (1 - ease_)], at_ + 6);
      const middle = add(W, mul(point, 0.115 * z));
      const E = line[6].slice(0, 3);
      const e = side * 6;
      const [ra, rb, rc] = [line[1][3], line[6][3], line[ARM - 1][3]];
      put("uCap", [...S, ra], e);
      put("uCap", [...E, rb], e + 1);
      put("uCap", [...E, rb], e + 2);
      put("uCap", [...W, rc], e + 3);
      put("uCap", [...W, rc], e + 4);
      put("uCap", [...add(W, mul(point, 0.17 * z)), 0.14 * z], e + 5);
      out.hands.push({ wrist: W, middle, aim: point, palm, r: melt > 0.4 || idle > 0.95 ? 0 : 0.13 * z * (1 - melt / 0.4) });
      out.shoulders.push(S);
    }
    put("uMelt", melts);
    out.melt = melts;
    // What presses on him: his own hands first, then whoever else does.
    const press = [load, ...out.hands.map((h) => [...h.middle, h.r]), ...s.touches];
    for (let i = 0; i < TOUCH; i++) put("uTouch", press[i] ?? [0, 0, 0, 0], i);
    for (let i = 0; i < RINGS; i++) {
      const r = s.rings[i];
      put("uRing", r ? [...onto(s, q, soft(s, r.from)), r.front * s.size] : [0, 0, 0, -99], i);
      put("uRingB", r ? [r.high * s.size, r.wide * s.size, r.light, 0] : [0, 1, 0, 0], i);
      put("uPool", (i === RINGS - 1 && s.call) || (s.pools?.[i] ?? [0, 0, 0, 0]), i);
    }
    const { kin } = s;
    U[slots.uKin] = Math.min(kin.length, KIN);
    U[slots.uKin + 1] = s.warm;
    U[slots.uKin + 2] = s.ground;
    U[slots.uKin + 3] = s.golden;
    put("uWarm", s.hearth ?? NONE);
    for (let i = 0; i < kin.length && i < KIN; i++) {
      put("uKinA", kin[i].a, i);
      put("uKinB", kin[i].b, i);
      put("uKinC", kin[i].c, i);
    }
    out.numbers = U;
    return out;
  }
  return {
    get form() { return form; },
    get next() { return next; },
    get now() { return now; },
    get nest() { return nest; },
    /**
     * How far down his head has to go (headUp) for the rim of his skin to lie that high on it: 1 at his crown, 0 at his middle, -1 under
     * his chin. At 1.1 he is shut over it, and at 2 it lies where he has the most room for it. Every body has its own depth. squash: how
     * flat he is pressed meanwhile.
     */
    inside(high, squash = 1) {
      const { nest: { top, hull, long, hollow, meets }, seat, half } = now;
      const hs = 1 + (squash - 1) * 0.35; // his head is pressed less flat than he is (soul.js)
      // How far the top of his skin has to come up on his head for that.
      let a = -0.6, b = 1.3;
      for (let i = 0; i < 12; i++) {
        const m = (a + b) / 2;
        if (inFront(rimOf(meets, m)) < Math.min(high, 1.1)) a = m;
        else b = m;
      }
      const rim = (top[1] - seat[1]) * squash - (b * hull[1] + half[1]) * hs;
      // A long neck goes along with him, nearly all of the way.
      let at = rim - long * squash;
      if (long > 0) for (let i = 0; i < 5; i++) at = rim - goes(Math.max(0, -at / long)) * long * squash;
      return mix(at, Math.min(at, (hollow - seat[1]) * squash - half[1] * hs), clamp((high - 1.1) / 0.9));
    },
    /** He starts turning into someone else: `skin` in his stance says how far that has come. */
    become(name_) { next = name_ === form.name ? null : formOf(name_); tell(); },
    /** And there he is. */
    settle() { if (next) form = next; next = null; tell(); },
    soft, stand, measure, numbers: inC?.numbers ?? U,
  };
}
