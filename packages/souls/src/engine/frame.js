// How a Soul is framed: how large he is, how near we look at him, and a camera that puts his feet on a line of the picture.
import { framing } from "./film/look.js";
import { camera, clamp, smooth, unit } from "./film/math.js";
import { besideHim } from "./film/rig.js";
import { CROWN, slots } from "./film/shaders.js";
import { formOf } from "./film/shapes.js";
import { onGone } from "./who.js";

// The same distance and the same small look down on him everywhere, so that he is the same Soul on every canvas.
const FAR = 12.8;
const OVER = 0.88;
/** Where the camera of an introduction is aimed when nothing moves: arrivals/*.js say theirs from here, for all of them. */
export const USUAL = [0, 1.32, 0];

const boxes = new Map();
onGone((name) => boxes.delete(name));
/**
 * The room he takes, from the middle of his feet: to either side, and up. With his arms beside him, and with what grows on his
 * head standing straight up, as it does when he is glad.
 */
export function roomOf(name) {
  if (boxes.has(name)) return boxes.get(name);
  const { build, surface, skull } = formOf(name);
  const { seat, crown = [], hover = 0, size = 1 } = build;
  const [w, h] = skull.half;
  let side = 0;
  let top = 0;
  const reaches = (x, y) => {
    side = Math.max(side, Math.abs(x));
    top = Math.max(top, y);
  };
  for (let i = 0; i < 12; i++) for (let j = 0; j <= 16; j++) {
    const [x, y] = surface.at(i / 12, j / 16);
    reaches(x, y);
    const [a, b] = skull.at(i / 12, j / 16);
    reaches(seat[0] + a, seat[1] + h + b);
  }
  reaches(besideHim(formOf(name)), 0);
  const tips = [];
  crown.forEach(({ at, to, bend = [0, 0, 0], long, wide, on, low = 0 }, i) => {
    const way = unit(to);
    const foot = tips[on]?.at.map((v, k) => v - way[k] * low * long) ?? [at[0] * w, seat[1] + h + at[1] * h];
    for (let s = 0.2; s <= 1.01; s += 0.1) {
      const [x, y] = [0, 1].map((k) => foot[k] + (way[k] + bend[k] * s) * s * long);
      reaches(Math.abs(x) + wide * 0.7 * (1 - s), y + wide * 0.7 * (1 - s));
    }
    // When he is glad it stands up, and what already stands does not get any higher.
    const up = (tips[on]?.up ?? foot[1]) + long * Math.min(1, way[1] + bend[1] + 0.5);
    reaches(0, up);
    tips[i] = { at: [0, 1].map((k) => foot[k] + (way[k] + bend[k]) * long), up };
  });
  const box = { side: side * size, top: top * size + hover, size };
  boxes.set(name, box);
  return box;
}

/** How we look at him: nearer to the small ones and from further off at the tall ones, but only partly, so that you still see who is small. */
export const viewOf = (name) => framing(formOf(name));

/**
 * A camera that shows `high` of the stage from the top of the picture to its bottom, with the floor under him at `ground` of
 * the way down. mid: what an introduction calls the middle, in this view of him (viewOf). Returns a maker of cameras: the
 * picture's `aspect`, and what moves it. more: [across, up], a picture that shows that many times as much round the same
 * middle. shift: he has gone there, and the camera with him. zoom, at: as an introduction says it.
 */
export function lens(high, ground, mid = USUAL[1]) {
  const tan = high / 2 / Math.hypot(FAR, OVER);
  // How far down the picture the floor comes with the camera aimed at this height. What stands on it is round: its front edge
  // lies a little nearer than its middle.
  const down = (aim) => {
    const { z, y, eye } = camera([0, aim + OVER, FAR], [0, aim, 0], 1, 1);
    const p = [-eye[0], -eye[1], 0.4 - eye[2]];
    const dot = (a) => p[0] * a[0] + p[1] * a[1] + p[2] * a[2];
    return 0.5 - dot(y) / -dot(z) / tan / 2;
  };
  let a = 0;
  let b = high;
  for (let i = 0; i < 30; i++) {
    const m = (a + b) / 2;
    if (down(m) < ground) a = m;
    else b = m;
  }
  const aim = (a + b) / 2;
  const under = 0.5 * (1 - ground) * high; // so much of the floor stays in the picture below his feet
  return (aspect, { more = [1, 1], shift = [0, 0], zoom = 1, at = USUAL } = {}) => {
    // What the introduction looks at stands where the middle of him usually stands, however near it comes.
    let y = at[1] - USUAL[1] + mid + (aim - mid) / zoom;
    // He is seen down to his feet, or clearly without them, and never cut off at his ankles.
    const off = y - ((high * more[1]) / zoom / 2 - under);
    y -= ((off + Math.sqrt(off * off + 0.002)) / 2) * (1 - smooth(1.25, 1.6, zoom));
    const to = [shift[0] + at[0], shift[1] + y, at[2]];
    return camera([to[0], to[1] + OVER, FAR + to[2]], to, 2 * Math.atan((tan * more[1]) / zoom), (aspect * more[0]) / more[1]);
  };
}

// ------------------------------------------------------------ room for what he does
const EACH = 1 / 30; // so often his double is looked at, in seconds
const AHEAD = 0.8; // so long before he needs room the camera begins to go back, and so long after that it is where it was
const MOST = 0.72; // and it never goes back further than this
const FAR_OUT = 0.5; // who would need more than this is gone for a moment, and is meant to be
const LESS = 0.8;
const PARTS = 5; // his body, his head, his hands, and what grows on him

/**
 * An introduction says where its camera is, but not every stage is as high as the one it was drawn for, and on some of them there are
 * words beside him. So his double goes through it before him (film/rehearse.js) while this one watches, and then it is known how
 * much further back the camera has to be at every moment for all of him to be in the picture.
 *
 * watch: for `rehearse`. back({ view, cameraFor, box, edge }): a function of the time in his introduction that says by how much its
 * zoom is to be multiplied. view: the camera of the introduction. cameraFor, box: the lens of the stage and the size of his picture.
 * edge: how much of that is his: [from the left, from the top, to the right].
 */
export function roomFor(name, long) {
  const { surface, skull } = formOf(name);
  const body = [];
  const head = [];
  for (let i = 0; i < 6; i++) for (const v of [0.06, 0.3, 0.55, 0.8, 0.97]) {
    body.push(surface.at(i / 6, v).slice(0, 3));
    if (v < 0.9) head.push(skull.at(i / 6, v).slice(0, 3));
  }
  const many = body.length + head.length + 6 + CROWN * 2;
  const partOf = new Uint8Array(many);
  const steps = Math.ceil((long + 2 * AHEAD) / EACH) + 1; // and then it has long come back
  const places = new Float32Array(steps * many * 3).fill(NaN); // where each of these is on the stage at every step
  let seen = 0;

  function watch(soul, t) {
    const n = Math.min(steps - 1, Math.round(t / EACH));
    seen = n + 1;
    const { stance: s, out } = soul;
    if (!out || s.size < 0.05) return;
    let i = 0;
    const put = (part, p) => {
      partOf[i] = part;
      if (p) places.set(p, (n * many + i) * 3);
      i++;
    };
    const U = out.numbers;
    const on = (m, x, y, z) => [0, 1, 2].map((k) => U[m + k] * x + U[m + 4 + k] * y + U[m + 8 + k] * z + U[m + 12 + k]);
    const whole = s.only < 0.5; // or he is drawn up into his head
    for (const p of body) put(0, whole && out.soft(p));
    for (const p of head) put(1, on(slots.uHead, ...p));
    [slots.uHandL, slots.uHandR].forEach((m, side) => {
      put(2 + side, whole && on(m, 0, 0.32, 0));
      put(2 + side, whole && on(m, 0.13, 0.18, 0));
      put(2 + side, whole && on(m, -0.13, 0.18, 0));
    });
    const { half } = soul.rig.now;
    for (let j = 0; j < CROWN; j++) {
      const c = slots.uCrown + j * 16;
      const [far, wide] = [U[c + 7], U[c + 11]];
      const there = U[c + 3] > -0.5 && far > 0.02;
      for (const u of [0.6, 1]) {
        put(4, there && on(slots.uHead, ...[0, 1, 2].map((k) => U[c + k] * half[k] + (U[c + 4 + k] * u + U[c + 8 + k] * u * u) * far + (k === 1 ? wide * (1 - u) : 0))));
      }
    }
  }

  function back({ view, cameraFor, box: [w, h], edge: [left, top, right] }) {
    const shot = { zoom: 1, at: [...USUAL] };
    const eased = 1 - Math.exp(-EACH * 11); // as the stage eases it
    const need = Array.from({ length: PARTS }, () => new Float64Array(steps).fill(1));
    const across = (V, x, y, z, q) => (0.5 + (V[0] * x + V[4] * y + V[8] * z + V[12]) / q / 2) * w;
    const down = (V, x, y, z, q) => (0.5 - (V[1] * x + V[5] * y + V[9] * z + V[13]) / q / 2) * h;
    const depth = (V, x, y, z) => V[3] * x + V[7] * y + V[11] * z + V[15];
    // `off`: so far a place is out. `comes`: so far it comes in when the camera goes back to LESS, and so on in even steps.
    const fits = (off, comes) => (off <= 0 ? 1 : comes <= 0 ? 0 : 1 - ((1 - LESS) * off) / comes);
    for (let n = 0; n < seen; n++) {
      const { zoom = 1, at: to = USUAL } = view?.(n * EACH) ?? {};
      const q = n ? eased : 1;
      shot.zoom += (zoom - shot.zoom) * q;
      for (let k = 0; k < 3; k++) shot.at[k] += (to[k] - shot.at[k]) * q;
      const now = cameraFor(w / h, shot).vp;
      let then = null;
      for (let i = 0, o = n * many * 3; i < many; i++, o += 3) {
        const x = places[o], y = places[o + 1], z = places[o + 2];
        if (x !== x) continue;
        const q1 = depth(now, x, y, z);
        const px = across(now, x, y, z, q1);
        const py = down(now, x, y, z, q1);
        if (px >= left && px <= right && py >= top) continue;
        then ??= cameraFor(w / h, { zoom: shot.zoom * LESS, at: shot.at }).vp;
        const q2 = depth(then, x, y, z);
        const bx = across(then, x, y, z, q2) - px;
        const part = need[partOf[i]];
        part[n] = Math.min(part[n], fits(left - px, bx), fits(px - right, -bx), fits(top - py, down(then, x, y, z, q2) - py));
      }
    }
    // What comes in from outside, or goes so far out that no camera should follow it, does so on purpose.
    let line = new Float64Array(steps).fill(1);
    for (const part of need) {
      for (let n = 0; n < steps; n++) {
        if (part[n] >= 1) continue;
        const from = n;
        let least = 1;
        while (n < steps && part[n] < 1) least = Math.min(least, part[n++]);
        if (from > 1 && least > FAR_OUT) for (let i = from; i < n; i++) line[i] = Math.min(line[i], Math.max(MOST, part[i]));
      }
    }
    if (line.every((k) => k >= 1)) return null;
    // As far back as is needed at any moment near this one, and then all its corners rounded over as long: that is never too little.
    const far = Math.round(AHEAD / EACH);
    const third = Math.floor(far / 3);
    const over = (list, i, half, f, start) => {
      let v = start;
      for (let j = i - half; j <= i + half; j++) v = f(v, list[clamp(j, 0, steps - 1)]);
      return v;
    };
    line = line.map((_, i) => over(line, i, far, Math.min, 1));
    for (let r = 0; r < 3; r++) line = line.map((_, i) => over(line, i, third, (a, b) => a + b, 0) / (2 * third + 1));
    return (t) => {
      const x = clamp(t / EACH, 0, steps - 1.001);
      const i = Math.floor(x);
      return line[i] + (line[i + 1] - line[i]) * (x - i);
    };
  }
  return { watch, back };
}
