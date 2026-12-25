// The people in a scene with several of them, whichever it is: how each of them is, what he measures, how he gets from one place to another,
// how he stands when he bends, and where two of them touch. What makes a scene of that is in ../together.js, hands.js and wave.js.
import { TAU, add, clamp, mad, mix, mul, qrot, qturn, smooth, sub, unit } from "../math.js";
import { slots } from "../shaders.js";

/**
 * How somebody is in a crowd, from 0 to 1. eager: how soon he is off. bounce: how high he hops. open: whether he opens his own
 * arms on the way. shy: whether he comes at all before he is asked. stiff: how upright he stays.
 */
export const tempers = {
  lively: { eager: 1, bounce: 1, open: 0.5, shy: 0, stiff: 0 },
  sunny: { eager: 0.65, bounce: 0.7, open: 1, shy: 0, stiff: 0 },
  polite: { eager: 0.25, bounce: 0.25, open: 0, shy: 0.2, stiff: 1 },
  shy: { eager: 0, bounce: 0.45, open: 0, shy: 1, stiff: 0 },
};

// How the eleven are, and anybody new by what he was made with (../make.js). A mix is as whoever gives him his name (app/mix.js).
const ways = { veil: "lively", kite: "lively", flare: "lively", bud: "sunny", sol: "sunny", dew: "sunny", puff: "sunny", reed: "polite", drift: "polite", peach: "shy" };
const made = { lively: "lively", calm: "sunny", exact: "polite", dreamy: "shy" };
/** How somebody is in a crowd, from 0 to 1 each: as it is said, one of `tempers` or numbers of his own, or else by who he is. */
export function temperOf({ name, rig }, said = ways[name.split(":")[0]] ?? made[rig.form.build.made?.temper]) {
  return { eager: 0.5, bounce: 0.6, open: 0.3, shy: 0.1, stiff: 0.2, ...(typeof said === "string" ? tempers[said] : said) };
}

// ------------------------------------------------------------ what each of them measures
const FINE = 36;
const known = new WeakMap(); // for each form, once it has been measured
/** Everything about his shape that counts here, in units of the stage. */
export function* measured({ rig: { form } }) {
  if (known.has(form)) return known.get(form);
  const { build, surface, skull } = form;
  const { size = 1, hover = 0, seat, arms, body } = build;
  const [tail, back, runs = 2] = body.sweep ?? [0, 0, 2];
  // Half his width at every height. A tail that trails off over the floor is no part of that.
  const wide = new Float64Array(FINE + 1);
  const at = new Float64Array(FINE + 1); // where along his outline that height is
  for (let j = 0; j <= 60; j++) {
    const v = j / 60;
    let r = 0;
    let y = 0;
    for (let i = 0; i < 16; i++) {
      const p = surface.at(i / 16, v);
      const k = clamp(1 - p[1] / surface.height) ** runs;
      const [x, z] = [p[0] - tail * k, (p[2] - back * k) / body.depth];
      r += Math.hypot(x, z) / 16;
      y = p[1];
    }
    const i = Math.round(clamp(y / surface.height) * FINE);
    if (r > wide[i]) wide[i] = r;
    at[i] = v;
    yield;
  }
  for (let i = 1; i <= FINE; i++) if (!wide[i]) [wide[i], at[i]] = [wide[i - 1], at[i - 1]];
  const read = (list, y) => {
    const x = clamp(y / surface.height) * FINE;
    const i = Math.min(FINE - 1, Math.floor(x));
    return mix(list[i], list[i + 1], x - i);
  };
  const [w, h, d] = skull.half;
  const all = {
    size, hover, depth: body.depth, tail: Math.abs(tail) > 0.4 ? Math.sign(tail) : 0,
    body: surface.height * size + hover,
    tall: (seat[1] + 2 * h + (build.head.point ?? 0)) * size + hover,
    head: { y: (seat[1] + h) * size + hover, z: seat[2] * size, r: ((w + h + d) / 3) * size, w: w * size, h: h * size },
    shoulder: { x: arms.shoulder[0] * size, y: arms.shoulder[1] * size + hover, z: arms.shoulder[2] * size },
    long: (arms.upper + arms.fore) * size,
    thick: arms.thick[2] * size,
    broad: Math.max(...wide) * size,
    /** Half his width, that high above the floor. */
    girth: (y) => {
      const own = (y - hover) / size;
      return own < 0 || own > surface.height ? 0 : read(wide, own) * size;
    },
    /** Where along his outline that height is. */
    along: (y) => read(at, (y - hover) / size),
  };
  known.set(form, all);
  return all;
}
/** The same for somebody who is `k` times as large as he really is. */
export function scaled(m, k) {
  if (Math.abs(k - 1) < 1e-4) return m;
  const all = { ...m, girth: (y) => k * m.girth(y / k), along: (y) => m.along(y / k) };
  for (const n of ["size", "hover", "body", "tall", "long", "thick", "broad"]) all[n] *= k;
  for (const n of ["head", "shoulder"]) all[n] = Object.fromEntries(Object.entries(m[n]).map(([a, v]) => [a, v * k]));
  return all;
}
/** How far apart two of them stand when they just touch, and at which height they do. */
export function touching(a, b) {
  let far = 0;
  let high = 0;
  const top = Math.min(a.body, b.body);
  for (let i = 1; i < 30; i++) {
    const y = (top * i) / 30;
    const r = a.girth(y) + b.girth(y);
    if (r > far) [far, high] = [r, y];
  }
  return [far, high];
}
/** How deep somebody is for his width, seen from `way` round him: 1 from the side. */
export const deep = (m, way) => 1 / Math.hypot(Math.sin(way), Math.cos(way) / m.depth);

// ------------------------------------------------------------ how somebody gets from one place to another
const G = 13.4; // as in soul.js
const SOFT = 0.3; // how softly he comes down between two hops, and goes up again: a ball would do it at once, he does not
const PARTS = 48; // in so many pieces a way is worked out
const FEELS = 4.4; // so many units a second somebody's speed may give way while his feet are down, and still look even
/**
 * One way, there or back: in hops, or in one long glide for whoever floats. land: how much of his speed he still has at the end.
 * A short hop is over when he comes down: he gets on in the air, and stands for a moment. In a long one he has too much speed for that, and it
 * only gives way a little under his feet. He gets going softly in any case, and slows down before he is there.
 */
export function leg(o, from, takes, land) {
  const n = o.floats ? 1 : Math.max(1, Math.round(takes / o.beat));
  const each = takes / n;
  const starts = o.floats ? 0.42 * takes : Math.min(0.34, 0.45 * takes, 0.8 * each);
  const ends = o.floats ? (land ? 0.3 : 0.5) * takes : Math.min(land ? 0.24 : 0.32, 0.4 * takes);
  const fast = (o.far ?? 2) / Math.max(takes - 0.5 * starts - 0.5 * (1 - land) * ends, 0.1);
  const gives = o.floats ? 0 : clamp(FEELS / fast) * 0.92;
  const goes = (t) => {
    const down = 0.5 + 0.5 * Math.cos((TAU * t) / each); // 1 while his feet are down
    return smooth(0, starts, t) * mix(land, 1, smooth(0, ends, takes - t)) * (1 - gives * down ** 1.6 * smooth(0, 0.5 * each, t) * smooth(0, 0.5 * each, takes - t));
  };
  // How far he is at the end of each piece, and how fast he goes there.
  const step = takes / PARTS;
  const fast_ = Float64Array.from({ length: PARTS + 1 }, (_, i) => goes(i * step));
  const far = new Float64Array(PARTS + 1);
  for (let i = 0; i < PARTS; i++) far[i + 1] = far[i] + (step * (fast_[i] + 4 * goes((i + 0.5) * step) + fast_[i + 1])) / 6;
  const all = far[PARTS];
  // ends: how fast he still is when he is there, in ways a second.
  return {
    from, takes, n, each, ends: fast_[PARTS] / all, high: o.floats ? 0 : Math.min(0.3, (G * Math.max(0.15, each - 0.1) ** 2) / 8),
    /** How far along he is, 0 to 1. */
    at(t) {
      const x = ((t - from) / takes) * PARTS;
      if (x <= 0) return 0;
      if (x >= PARTS) return 1;
      const i = Math.floor(x);
      const u = x - i;
      const [a, b] = [far[i], far[i + 1]];
      const [p, q] = [fast_[i] * step, fast_[i + 1] * step];
      return (a + u * (p + u * (3 * (b - a) - 2 * p - q + u * (2 * (a - b) + p + q)))) / all;
    },
  };
}

/** How high he is above the floor on a way: whoever floats goes up a little, whoever hops goes up and down. */
export function aloft(o, way, t) {
  const u = (t - way.from) / way.takes;
  if (u <= 0 || u >= 1) return 0;
  if (o.floats) return 0.13 * Math.sin(Math.PI * u) ** 2;
  const f = (u * way.n) % 1;
  const x = 4 * f * (1 - f);
  return (way.high * (Math.sqrt(x * x + SOFT * SOFT) - SOFT)) / (Math.sqrt(1 + SOFT * SOFT) - SOFT);
}
/** Whenever he comes down on it the floor lights up, and all that is loose in him goes on for a moment. */
export function lands(o, way, me) {
  if (o.floats) return;
  const hit = (4 * way.high) / way.each;
  for (let k = 1; k <= way.n; k++) me.at(way.from + k * way.each, () => {
    me.loose.push("bellyY", -0.3 * hit);
    me.loose.push("sloshY", -0.9 * hit);
    me.ripple(0.16 * hit, [0, 0.1, 0.5], 4.6, 0.34);
    me.splash(clamp(0.2 * hit, 0.1, 1.1));
  });
}

// ------------------------------------------------------------ how he stands
/** Somebody as he would stand at `at`, turned by `turn` and bent by `lean`: where a place of his own comes to be. */
export const posed = (o, at, turn, lean) => {
  const { rig } = o.soul;
  const s = { squash: 1 + (o.press_ ?? 0), breath: 0, twist: 0, sway: 0, bend: lean, belly: [0, 0, 0], wide: 0 };
  const q = qturn(turn, 0, 0);
  return (p) => add(mul(qrot(q, rig.soft(s, p)), o.m.size), [at[0], o.m.hover - (o.down ?? 0), at[1]]);
};
export function headIn(o, at, turn, lean, roll = 0) {
  const { seat, half } = o.soul.rig.now;
  const on = posed(o, at, turn, lean);
  const low = on(seat);
  const up = unit(sub(on([seat[0], seat[1] + 0.05, seat[2]]), low));
  return add(mad(low, up, half[1] * o.m.size), [roll * half[1] * 0.85 * o.m.size, 0, 0]);
}
/** How he has to bend so that his head comes to stand over [x, z], and no further than `most`. */
export function bendTo(o, at, turn, [x, z], most, roll) {
  let lean = [0, 0];
  const [c, s] = [Math.cos(turn), Math.sin(turn)];
  for (let i = 0; i < 12; i++) {
    const h = headIn(o, at, turn, lean, roll);
    const [dx, dz] = [x - h[0], z - h[2]];
    const k = 1.6 / (o.m.head.y - o.m.hover);
    lean = [lean[0] + (c * dx - s * dz) * k, lean[1] + (s * dx + c * dz) * k];
    const l = Math.hypot(...lean);
    if (l > most) lean = lean.map((v) => (v * most) / l);
  }
  return lean;
}
/** A bow over a whole way, widest at `top`: one long even curve, however short the way is. k: how far along he is, 0 to 1. */
export const bow = (k, top) => (k <= 0 || k >= 1 ? 0 : (k / top) ** (4 * top) * ((1 - k) / (1 - top)) ** (4 * (1 - top)));
export const MOST_BOW = 1; // so far somebody goes out of his way for somebody else, in units
export const LEVELS = 9;
/** The middle of him at a few heights, from the floor to his shoulders. */
export const spine = (o, on) => Array.from({ length: LEVELS }, (_, k) => on([0, (o.soul.rig.now.height * (k + 0.35)) / LEVELS, 0]));
export let mx = 0;
export let mz = 0;
/** The middle of him that high above the floor: mx, mz. */
export function midst(line, y) {
  let k = 0;
  while (k < LEVELS - 2 && line[k + 1][1] < y) k++;
  const [a, b] = [line[k], line[k + 1]];
  const t = clamp((y - a[1]) / Math.max(b[1] - a[1], 1e-6), -1, 1.5);
  mx = a[0] + (b[0] - a[0]) * t;
  mz = a[2] + (b[2] - a[2]) * t;
}
/**
 * Where his shadow lies, and his light by night: under his weight, and that is not where his foot is when he leans on somebody. much: how much of that
 * counts. x, z: so far from there it lies besides, and `up`: so much higher than his foot is he hangs, and the softer it is. Goes straight to the card,
 * once he is measured (`floor` in shaders.js).
 */
export function shades(o, much, x = 0, z = 0, up = 0) {
  const { out, stance: { at }, rig } = o.soul;
  const U = out.numbers;
  const m = out.soft([0, 0.42 * rig.now.height, 0]);
  U[slots.uFront + 2] = (0.6 * (m[0] - at[0]) + x) * much;
  U[slots.uFront + 3] = (0.6 * (m[2] - at[2]) + z) * much;
  U[slots.uFoot + 3] = up * much;
}
/** Where two of them are most in each other: how far, how high up, the way from the one to the other, their middles there, and how far their skins are from those. */
const hit = { into: 0, y: 0, ux: 0, uz: 0, ax: 0, az: 0, bx: 0, bz: 0, ra: 0, rb: 0 };
/** Finds that place, and leaves it in `hit`. It is asked for thousands of times, so nothing is made here. */
export function meet(a, b, la, lb, ta, tb) {
  hit.into = -9;
  // Whoever is up in the air, or sits on somebody (`lift`), touches nobody who is lower than his foot.
  const ha = a.lift ?? 0;
  const hb = b.lift ?? 0;
  const low = Math.max(ha, hb);
  const top = Math.min(a.m.body + ha, b.m.body + hb) - low;
  if (top <= 0) return hit;
  const ca = Math.cos(ta);
  const sa = Math.sin(ta);
  const cb = Math.cos(tb);
  const sb = Math.sin(tb);
  for (let k = 0; k < LEVELS; k++) {
    const y = low + (top * (k + 0.5)) / LEVELS;
    midst(la, y);
    const ax = mx;
    const az = mz;
    midst(lb, y);
    const x = mx - ax;
    const z = mz - az;
    const l = Math.sqrt(x * x + z * z) || 1e-6;
    const ux = x / l;
    const uz = z / l;
    // How deep each is for his width, that way round him (`deep`).
    const ra = a.m.girth(y - ha) / Math.sqrt((ux * ca - uz * sa) ** 2 + ((uz * ca + ux * sa) / a.m.depth) ** 2);
    const rb = b.m.girth(y - hb) / Math.sqrt((ux * cb - uz * sb) ** 2 + ((uz * cb + ux * sb) / b.m.depth) ** 2);
    const into = ra + rb - l;
    if (into <= hit.into) continue;
    hit.into = into;
    hit.y = y;
    hit.ux = ux;
    hit.uz = uz;
    hit.ax = ax;
    hit.az = az;
    hit.bx = mx;
    hit.bz = mz;
    hit.ra = ra;
    hit.rb = rb;
  }
  return hit;
}

/**
 * Where in the picture the middle of the scene comes to be, and how many pixels one unit is large, when the camera is so `near` (0 to 1). In the row that is
 * `from` and `unit`; near it wants to be `to`, and `most` times as large. But nobody is cut for that: whoever still stands far out in the row holds it
 * back, to the side and in size, until he has come. where(o): how far to the side somebody is, and how much nearer to the camera, which is `far` away;
 * x: what is in the middle. Wherever another one is the furthest out, it has no corner.
 */
export function framed(them, where, x, { from, to, near, most, unit, width, far }) {
  let l = 0;
  let r = 0;
  for (const o of them) {
    const [px, pz] = where(o);
    const k = far / Math.max(far - pz, 1); // who is nearer to it takes more of the picture
    const at = (px - x) * k;
    const w = (o.m.broad + 0.35 + 0.6 * o.m.long) * k; // with his arms
    l += Math.max(0, w - at) ** 12;
    r += Math.max(0, w + at) ** 12;
  }
  const [left, right] = [l ** (1 / 12) * unit, r ** (1 / 12) * unit];
  const soft = (a, b) => a / (1 + (a / b) ** 6) ** (1 / 6);
  const free = (room, least) => 0.5 * (room + Math.hypot(room, least));
  const wants = (to - from) * near;
  const on = from + Math.sign(wants) * soft(Math.abs(wants), free(wants < 0 ? from - left : width - from - right, 0.02 * width));
  const larger = most ** near - 1;
  const room = ((left / on) ** 12 + (right / (width - on)) ** 12) ** (-1 / 12) - 1;
  return [on, unit * (1 + (larger > 0 ? soft(larger, free(room, 0.08)) : larger))];
}
