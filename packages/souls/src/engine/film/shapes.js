// Turns what a Soul is made of (souls/*.js) into surfaces. One unit is half of Cairn's width; the ground is at y = 0.
import { clamp, cross, mix, smooth, sub, unit } from "./math.js";
import { builds } from "./souls/index.js";

/** A smooth line past these points: a uniform cubic B-spline, clamped at both ends. Writes where it is at `t` into `to`. */
export function curve(points) {
  const p = Float64Array.from([points[0], points[0], ...points, points.at(-1), points.at(-1)].flat());
  const spans = p.length / 2 - 3;
  return (t, to) => {
    const x = clamp(t, 0, 0.999999) * spans;
    const i = Math.floor(x);
    const f = x - i;
    const g = 1 - f;
    const a = (g * g * g) / 6;
    const b = (3 * f * f * f - 6 * f * f + 4) / 6;
    const c = (-3 * f * f * f + 3 * f * f + 3 * f + 1) / 6;
    const d = (f * f * f) / 6;
    for (let k = 0, o = i * 2; k < 2; k++, o++) to[k] = a * p[o] + b * p[o + 2] + c * p[o + 4] + d * p[o + 6];
  };
}

/** The line walked at an even pace, so that rings lie evenly over the body. */
function even(line, n = 512) {
  const run = new Float64Array(n + 1); // how far it is to each of these places
  const across = new Float64Array(n + 1);
  const up = new Float64Array(n + 1);
  const p = [0, 0];
  for (let i = 0; i <= n; i++) {
    line(i / n, p);
    across[i] = p[0];
    up[i] = p[1];
    if (i) run[i] = run[i - 1] + Math.sqrt((p[0] - across[i - 1]) ** 2 + (p[1] - up[i - 1]) ** 2);
  }
  return (t) => {
    const want = clamp(t) * run[n];
    let a = 0;
    let b = n;
    while (b - a > 1) {
      const m = (a + b) >> 1;
      if (run[m] < want) a = m;
      else b = m;
    }
    const k = (want - run[a]) / Math.max(1e-9, run[b] - run[a]);
    return [mix(across[a], across[b], k), mix(up[a], up[b], k)];
  };
}

/** The larger of two, without an edge where the one takes over from the other: `k` is how far they run into each other. */
const melted = (a, b, k) => {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.max(a, b) + h * h * k * 0.25;
};
/** From a place on his axis this high, going this way: how far out his skin is, `far`, and further where a ball stands out of it. */
function through(balls, melt, high, x, y, z, far) {
  for (let i = 0; i < balls.length; i += 4) {
    const bx = balls[i];
    const by = balls[i + 1] - high;
    const bz = balls[i + 2];
    const big = balls[i + 3];
    if (y === 0 && by * by >= big * big) continue; // all of it is higher up, or lower down
    const on = bx * x + by * y + bz * z;
    const q = big * big - bx * bx - by * by - bz * bz + on * on;
    // A ball has to begin and to end inside him.
    if (q > 0 && on > 0) far = melted(far, on + Math.sqrt(q), melt);
  }
  return far;
}

// A skin is rings, one over the other, of thousands of places. What all of one ring have in common is worked out once for the
// ring, and what those have in common that lie over each other once for them. So for the place itself hardly anything is left.
/**
 * How many numbers are known of a ring: half his width there, its height, how deep his folds are, how far his belly comes
 * forward, where its middle lies (across, and in depth), and how much of his balls shows.
 */
export const RING = 7;
/** And of one way round him: its sine and cosine, how far out his skin lies there (1: as on a circle), and where in a fold that is. */
export const SIDE = 4;

/**
 * Places on ring `j` of these, as many as there are `sides`. The same is written down in core/skin.c, which does all of him at
 * once: what is changed here has to be changed there (tools/core.test.mjs tells).
 * depth: how deep he is for his width. solid: his balls stand out from his middle to all sides, as on a head, and not from his axis.
 */
function lay({ depth, balls, melt, solid }, rings, j, sides, many, to) {
  const o = j * RING;
  const half = rings[o];
  const high = rings[o + 1];
  const deep = rings[o + 2];
  const fore = rings[o + 3];
  const across = rings[o + 4];
  const back = rings[o + 5];
  const round = rings[o + 6];
  for (let i = 0; i < many; i++) {
    const s = sides[i * SIDE];
    const c = sides[i * SIDE + 1];
    let r = half * sides[i * SIDE + 2] * (1 + deep * sides[i * SIDE + 3]);
    if (balls && !solid) r += (through(balls, melt, high, s, 0, c, r) - r) * round;
    let x = s * r + across;
    let y = high;
    let z = c * r * depth + fore * (0.5 + 0.5 * c) * Math.min(1, r * 1.6) + back;
    if (balls && solid) {
      const l = Math.sqrt(x * x + y * y + z * z) || 1e-9;
      x /= l;
      y /= l;
      z /= l;
      const out = through(balls, melt, 0, x, y, z, l);
      x *= out;
      y *= out;
      z *= out;
    }
    to[i * 3] = x;
    to[i * 3 + 1] = y;
    to[i * 3 + 2] = z;
  }
}

const one = { ring: new Float64Array(RING), side: new Float64Array(SIDE), at: new Float64Array(3) };
/**
 * Any surface of `u` (once round, from his front) and `v` (from below to the top).
 * plan: { ring(v, to, o), side(u, to, o) }, which write down what is known of a ring and of a way round, and what `lay` needs.
 */
const surfaceOf = (plan, more) => {
  const at = (u, v) => {
    plan.ring(v, one.ring, 0);
    plan.side(u, one.side, 0);
    lay(plan, one.ring, 0, one.side, 1, one.at);
    return [one.at[0], one.at[1], one.at[2]];
  };
  return {
    plan,
    /** The place there. */
    at,
    /** The place, which way is out, and which way is round him. */
    frame(u, v) {
      const e = 0.0016;
      const vv = clamp(v, 0.005, 0.995);
      const p = at(u, v);
      const du = sub(at(u + e, vv), at(u - e, vv));
      const dv = sub(at(u, vv + e), at(u, vv - e));
      return { p, n: unit(cross(du, dv)), t: unit(du) };
    },
    /** Many at once: places on a ring, for the grid (geometry.js). */
    lay: (rings, j, sides, many, to) => lay(plan, rings, j, sides, many, to),
    ...more,
  };
};

/**
 * The body at rest. line: its silhouette from below to the top as [half width, height]. depth: how deep it is for its
 * width. belly, bellyAt: how far it comes forward, and at what height. lobes: { n, much, from, to, turn } folds or
 * bumps round it, strongest at height `from` and gone at `to`. facets: 2 is round, towards 1 a diamond, above 2 a
 * rounded block. sweep: [x, z, power] where it trails off to at the ground. balls: [[x, y, z, how large], ...] soft balls
 * that belong to it, as a cloud has them, and melt: how softly they run into it and into each other.
 */
export function bodySurface(b) {
  const line = even(curve(b.line));
  const height = Math.max(...b.line.map((p) => p[1]));
  const wide = Math.max(...b.line.map((p) => p[0]));
  const low = Math.min(...b.line.map((p) => p[1]));
  const { lobes, facets = 2, sweep, balls, melt = 0.16, belly = 0, bellyAt = 0.7, depth } = b;
  const turn = lobes?.turn ?? 0;
  const power = sweep?.[2] ?? 2;
  return surfaceOf(
    {
      depth, balls: balls ? Float64Array.from(balls.flat()) : null, melt, solid: false,
      ring(v, to, o) {
        const [r, y] = line(v);
        to[o] = r;
        to[o + 1] = y;
        to[o + 2] = lobes ? lobes.much * (1 - smooth(lobes.from, lobes.to, y)) : 0;
        to[o + 3] = belly * Math.exp(-(((y - bellyAt) / 0.5) ** 2));
        const k = sweep ? clamp(1 - y / height) ** power : 0;
        to[o + 4] = sweep ? sweep[0] * k : 0;
        to[o + 5] = sweep ? sweep[1] * k : 0;
        // Below his balls are round as well, not cut off where the ground is.
        const l = 1 - clamp((y - low) / (0.24 * height));
        to[o + 6] = Math.sqrt(1 - l * l);
      },
      side(u, to, o) {
        const a = u * Math.PI * 2;
        const s = Math.sin(a);
        const c = Math.cos(a);
        to[o] = s;
        to[o + 1] = c;
        to[o + 2] = facets === 2 ? 1 : (Math.abs(s) ** facets + Math.abs(c) ** facets) ** (-1 / facets);
        to[o + 3] = lobes ? Math.cos(lobes.n * (a + turn)) : 0;
      },
    },
    { line, height, wide }
  );
}

/**
 * The head at rest, round its own middle. w, h, d: half its width, height and depth. top, bottom, side: how square it is
 * above and below its middle and round it: 2 is an ellipse, 4 a soft block. taper: wider above (more than 0) or
 * below. cheeks: fuller low down. point: how far it is drawn up into a tip, and pinch: how narrow it gets there.
 * flat: how much of the top is pressed flat, 0 to 1. lean: [x, z] where its tip leans to. balls, melt: as on the body,
 * from the middle of his head.
 */
export function headSurface(h) {
  const { w, h: tall, d, top = 2.15, bottom = 2.15, side = 2.15, taper = 0, cheeks = 0.05, point = 0, pinch = 0, flat = 0, lean = [0, 0], balls, melt = 0.12 } = h;
  const square = (c, s, n) => (Math.abs(c) ** n + Math.abs(s) ** n) ** (-1 / n);
  return surfaceOf(
    {
      depth: d / w, balls: balls ? Float64Array.from(balls.flat()) : null, melt, solid: true,
      ring(v, to, o) {
        const b = (v - 0.5) * Math.PI;
        const k = square(Math.cos(b), Math.sin(b), Math.sin(b) > 0 ? top : bottom);
        const c = Math.cos(b) * k;
        let s = Math.sin(b) * k;
        const up = Math.max(s, 0);
        to[o] = c * (1 - cheeks * s - 0.03 * s * s) * (1 + taper * s) * (1 - pinch * up * up * (3 - 2 * up)) * w;
        if (flat > 0) s = Math.min(s, 1 - flat * 0.5 * smooth(0.2, 1, s) * (1 - 0.35 * c * c) * s);
        to[o + 1] = s * tall + point * up ** 3;
        to[o + 2] = to[o + 3] = to[o + 6] = 0; // no folds and no belly
        to[o + 4] = lean[0] * up ** 3;
        to[o + 5] = lean[1] * up ** 3;
      },
      side(u, to, o) {
        const a = u * Math.PI * 2;
        to[o] = Math.sin(a);
        to[o + 1] = Math.cos(a);
        to[o + 2] = square(to[o + 1], to[o], side);
        to[o + 3] = 0;
      },
    },
    { half: [w, tall, d] }
  );
}

const made = new Map();
/** All that is known about the shape of one Soul. Worked out once. */
export function formOf(name) {
  if (!builds[name]) throw new RangeError(`Unknown Soul ${name}`);
  if (!made.has(name)) {
    const build = builds[name];
    made.set(name, { name, build, surface: bodySurface(build.body), skull: headSurface(build.head) });
  }
  return made.get(name);
}
/** What there is to see of a head from the front, with all that bulges from it: [half its width, how far its middle is over the middle of the head]. */
export function headSeen(name) {
  const form = formOf(name);
  if (!form.seen) {
    let x = 0, low = 0, top = 0;
    for (let i = 0; i < 24; i++) for (let j = 0; j <= 16; j++) {
      const [a, b] = form.skull.at(i / 24, j / 16);
      x = Math.max(x, Math.abs(a));
      low = Math.min(low, b);
      top = Math.max(top, b);
    }
    const size = form.build.size ?? 1;
    form.seen = [x * size, ((low + top) / 2) * size];
  }
  return form.seen;
}
/** Adds a build of your own under a name, for a Soul with the head of one and the body of another. */
export function addBuild(name, build) {
  builds[name] = build;
  made.delete(name);
  return name;
}
/** And lets go of it again. */
export function dropBuild(name) {
  delete builds[name];
  made.delete(name);
}
export { builds };
