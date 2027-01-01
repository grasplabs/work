// His own small life: what he does when nobody asks anything of him. Every moment is small and takes its time,
// and it is never the same twice: which side, which hand, how far and how long are thrown anew each time.
// Like an act (acts.js) a moment only says what and when; his body makes the movement of it.
import { TAU, mix, smooth } from "./math.js";
import { acts, bell, span } from "./acts.js";
import { SIDE, flatHands, hold } from "./poses.js";

const near = (name, by) => {
  const h = { ...flatHands[name] };
  for (const k in by) h[k] += by[k];
  return h;
};
/** Held up beside him, to look at. */
const SEE = { ...flatHands.wave, x: 1.42, y: 1.5, z: 0.7, ax: 0.08, ay: 0.98, az: 0.18, px: -0.85, py: 0.05, pz: 0.55, reach: 1.02, curl: 0.06 };
/** Pushed down and away, when he makes himself long. */
const LONG = { ...flatHands.loose, x: 1.5, y: 0.78, z: 0.02, ax: 0.4, ay: -0.9, az: -0.06, px: -0.5, py: 0, pz: -0.86, reach: 0.96, open: 1, curl: -0.1 };
/** At the side of his head. */
const ITCH = near("cheeks", { x: 0.16, y: 0.16, z: -0.3, ax: -0.25, az: -0.1 });
const BELLY = near("belly", { x: -0.2, y: -0.04 });
/** His hands folded, low: higher up they would lie on his chest. */
const FOLDED = near("clasp", { x: -0.02, y: -0.24 });
const FOLDS = near("over", { x: -0.02, y: -0.24 });
/** Before his mouth, when it opens wider than he meant it to. */
const YAWN = near("mouth", { x: 0.06, y: -0.1, z: 0.06 });

/**
 * often: how likely it is beside the others. long(r): how long it takes. In run(t, p, me): me.side is 1 or -1, me.hand
 * "L" or "R", me.long how long it takes this time, me.r four numbers from 0 to 1 that were thrown for this time.
 */
export const moments = {
  /** Something over there. Eyes first, then his head, then a little of all of him; and his eyes are the first to come back. */
  notice: {
    often: 2.6, long: (r) => 2 + 1.3 * r[0],
    run(t, p, { side: s, long: e, r, at, blink }) {
      const up = r[1] * 1.1 - 0.35;
      const eyes = span(t, 0, 0.06, e - 0.68, e - 0.6);
      const head = span(t, 0.05, 0.42, e - 0.6, e);
      const all = span(t, 0.18, 0.95, e - 0.65, e);
      // Now and then it turns out to be a little further on.
      const more = r[2] > 0.5 ? span(t, 0.85, 1.08, e - 0.6, e - 0.1) : 0;
      p.gazeX += s * (0.28 * eyes + 0.06 * more);
      p.gazeY += up * 0.42 * eyes;
      p.yaw += s * (0.33 * head + 0.17 * more);
      p.nod += up * 0.2 * head;
      p.roll -= s * 0.05 * head;
      p.twist += s * (0.1 * all + 0.04 * more);
      p.leanX += s * 0.045 * all;
      p.squash += 0.012 * all;
      at(e - 0.64, blink);
    },
  },
  /** You again. His head goes over to one side, and he comes a little closer. */
  tilt: {
    often: 1.5, long: (r) => 2.2 + 0.9 * r[0],
    run(t, p, { side: s, long: e, r }) {
      const on = span(t, 0.05, 0.5, e - 0.7, e);
      const over = r[2] > 0.55 ? smooth(1.05, 1.35, t) : 0;
      // Once in a while there is a wink in it.
      if (r[3] > 0.72) {
        const shut = span(t, e - 1.25, e - 1.15, e - 0.8, e - 0.66);
        p[s > 0 ? "winkR" : "winkL"] += shut;
        p.cheek += 0.6 * shut;
      }
      p.roll += s * mix(0.2, -0.13, over) * on;
      p.leanX += s * mix(0.03, -0.02, over) * on;
      p.leanZ += 0.055 * on;
      p.headZ += 0.03 * on;
      p.eyeH += 0.1 * on;
      p.eyeW += 0.03 * on;
      p.odd += s * 0.1 * on;
      p.heart += 0.35 * on;
      p.glow += 0.12 * on;
    },
  },
  /** A deep breath, all the way down. */
  sigh: { often: 1, long: () => 3, run: acts.sigh.run },
  /** He looks at his own hand, as if it were new. */
  hand: {
    often: 1.2, long: (r) => 3.3 + 0.7 * r[0],
    run(t, p, { hand: h, long: e }) {
      const s = h === "R" ? 1 : -1;
      const on = span(t, 0.05, 0.75, e - 0.95, e - 0.3);
      const see = span(t, 0.42, 0.52, e - 1.12, e - 1.02);
      const head = span(t, 0.46, 0.85, e - 1.05, e - 0.55);
      const over = span(t, 1.5, 1.9, 2.15, 2.5);
      const H = SIDE[h];
      hold(p, h, SEE, on);
      p[H.px] += 1.45 * over * on;
      p[H.curl] += 0.75 * (bell(t - 1.12, 0.12) + bell(t - 1.5, 0.12)) * on;
      p.gazeX += s * 0.32 * see;
      p.gazeY -= 0.12 * see;
      p.yaw += s * 0.36 * head;
      p.nod -= 0.06 * head;
      p.roll -= s * 0.1 * head;
      p.eyeH += 0.08 * see;
      p.leanX -= s * 0.04 * on;
      p.twist += s * 0.05 * head;
    },
  },
  /** A hand on his belly, two pats, and all of it wobbles. */
  pat: {
    often: 1.2, long: (r) => 3 + 0.4 * r[0],
    run(t, p, { hand: h, long: e, r, at, ripple, loose }) {
      const s = h === "R" ? 1 : -1;
      const on = span(t, 0.05, 0.6, e - 0.95, e - 0.3);
      const beats = r[1] > 0.55 ? [0.86, 1.2, 1.54] : [0.86, 1.24];
      let off = 0;
      beats.forEach((b, i) => {
        off += bell(t - b + 0.15, 0.085);
        at(b, () => { loose.push("bellyZ", -1.1 + 0.25 * i); loose.push("bellyY", -0.5); ripple(0.34, "belly", 3.2, 0.34); });
      });
      hold(p, h, BELLY, on);
      p[SIDE[h].z] += 0.2 * off * on;
      p[SIDE[h].az] += 0.4 * off * on;
      p.gazeX += s * 0.1 * on;
      p.gazeY -= 0.38 * span(t, 0.28, 0.36, 1.35, 1.43);
      p.nod -= 0.18 * span(t, 0.28, 0.62, 1.38, 1.8);
      // And that was good.
      const good = span(t, 1.45, 1.7, e - 0.5, e - 0.2);
      p.bend += 1.1 * good;
      p.open *= 1 - 0.45 * good;
      p.cheek += 0.8 * good;
      p.squash += 0.012 * good;
      p.roll -= s * 0.06 * good;
    },
  },
  /** A tune in his head. */
  hum: {
    often: 1.1, long: (r) => 4.9 + 1.6 * r[0],
    run(t, p, { side: s, long: e, r }) {
      const on = span(t, 0, 0.8, e - 1.1, e);
      const pace = TAU * (0.56 + 0.12 * r[1]);
      const w = s * Math.sin(t * pace);
      const after = s * Math.sin(t * pace - 0.6);
      p.leanX += 0.15 * w * on;
      p.tilt += 0.022 * w * on;
      p.twist += 0.08 * after * on;
      p.roll -= 0.17 * after * on;
      p.squash += (0.016 - 0.036 * w * w) * on;
      p.Ly += 0.08 * after * on;
      p.Ry -= 0.08 * after * on;
      p.bend += 0.95 * on;
      p.open *= 1 - 0.5 * on;
      p.cheek += 0.5 * on;
      p.nod += 0.04 * on;
      p.heart += 0.3 * on;
    },
  },
  /** Everything long for a moment, and then he lets it all go. */
  stretch: {
    often: 0.7, long: () => 3.9,
    run(t, p, { side: s }) {
      const up = span(t, 0.1, 1.2, 1.75, 2.15);
      const down = span(t, 1.8, 2.25, 2.5, 3.5);
      const shake = Math.sin((t - 2.3) * TAU * 2.1) * span(t, 2.3, 2.44, 2.8, 3.4);
      for (const k of ["L", "R"]) {
        hold(p, k, LONG, up);
        p[SIDE[k].lift] += 0.1 * up - 0.03 * down;
      }
      p.squash += 0.075 * up - 0.05 * down;
      p.chest += 0.05 * up;
      p.headUp += 0.03 * up - 0.01 * down;
      p.nod += 0.24 * up - 0.1 * down;
      p.roll += s * 0.07 * up;
      p.leanZ -= 0.05 * up;
      p.leanX += s * 0.04 * up;
      p.open *= 1 - 0.92 * up;
      p.yaw += 0.17 * shake;
      p.twist += 0.06 * Math.sin((t - 2.38) * TAU * 2.1) * span(t, 2.38, 2.5, 2.8, 3.4);
    },
  },
  /** Rocking on his heels with his hands together, waiting. */
  wait: {
    often: 0.9, long: (r) => 4.8 + 1.2 * r[0],
    run(t, p, { side: s, long: e }) {
      const on = span(t, 0, 0.8, e - 1.15, e - 0.45);
      const rock = Math.sin((t - 0.5) * TAU * 0.47) * span(t, 0.5, 1.1, e - 1.4, e - 0.5);
      const away = span(t, 1.15, 1.22, 2.75, 2.82);
      hold(p, s > 0 ? "L" : "R", FOLDS, on);
      hold(p, s > 0 ? "R" : "L", FOLDED, on);
      p.leanZ += 0.07 * rock;
      p.pitch += 0.014 * rock;
      p.squash += 0.014 * rock;
      p.nod -= 0.06 * rock;
      p.gazeX += s * 0.3 * away;
      p.gazeY += 0.42 * away;
      p.yaw += s * 0.2 * span(t, 1.2, 1.6, 2.7, 3.2);
      p.nod += 0.13 * span(t, 1.2, 1.6, 2.7, 3.2);
    },
  },
  /** An itch, up there. He leans his head into his hand, and rubs it slowly. */
  itch: {
    often: 0.8, long: () => 3.3,
    run(t, p, { hand: h }) {
      const s = h === "R" ? 1 : -1;
      const H = SIDE[h];
      const on = span(t, 0.02, 0.62, 2.0, 2.7);
      const rub = Math.sin((t - 0.7) * TAU * 2.2) * span(t, 0.7, 0.9, 1.75, 2.1);
      const good = span(t, 0.66, 0.9, 1.85, 2.3);
      hold(p, h, ITCH, on);
      p[H.y] += 0.085 * rub;
      p[H.ax] += 0.2 * rub;
      p[H.lift] += 0.05 * on;
      p.roll += s * (0.17 * on + 0.03 * rub);
      p.nod -= 0.06 * on;
      p.open *= 1 - 0.6 * good;
      p.bend += 0.8 * good;
      p.gazeX -= s * 0.2 * on;
      p.gazeY += 0.22 * on;
      p.leanX -= s * (0.04 * on - 0.012 * rub);
    },
  },
  /** Something small flies past, and his eyes go with it. */
  follow: {
    often: 1.3, long: (r) => 4 + 1.2 * r[0],
    run(t, p, { side: s, long: e, r, at, blink }) {
      const on = span(t, 0, 0.12, e - 0.95, e - 0.85);
      const head = span(t, 0.1, 0.5, e - 0.85, e - 0.25);
      const across = (u) => s * (mix(-0.85, 0.9, u) + 0.2 * Math.sin(u * TAU * 1.5));
      const high = (u) => -0.2 + 0.85 * u + 0.28 * Math.sin(u * TAU * 1.2 + 6 * r[1]);
      const [u, v] = [smooth(0.1, e - 0.9, t), smooth(0.24, e - 0.76, t)];
      p.gazeX += 0.55 * across(u) * on;
      p.gazeY += 0.5 * high(u) * on;
      p.yaw += 0.38 * across(v) * head;
      p.nod += 0.2 * high(v) * head;
      p.twist += 0.09 * across(v) * head;
      p.leanX += 0.04 * across(v) * head;
      p.eyeH += 0.1 * on;
      p.heart += 0.25 * on;
      at(e - 0.8, blink);
    },
  },
  /** Two small bends of the knees he doesn't have: ready when you are. */
  bounce: {
    often: 0.9, long: () => 1.9,
    run(t, p) {
      const down = bell(t - 0.22, 0.12) + 0.7 * bell(t - 0.72, 0.12);
      const up = bell(t - 0.46, 0.12) + 0.6 * bell(t - 0.96, 0.13);
      p.squash += 0.045 * up - 0.075 * down;
      p.nod += 0.07 * up - 0.06 * down;
      for (const k of ["L", "R"]) {
        p[SIDE[k].y] += 0.1 * up;
        p[SIDE[k].x] += 0.05 * up;
        p[SIDE[k].lift] += 0.03 * up;
      }
      p.eyeH += 0.08 * span(t, 0.2, 0.3, 1.1, 1.5);
      p.cheek += 0.5 * span(t, 0.6, 0.8, 1.2, 1.6);
    },
  },
  /** His eyes grow heavy. He starts, and hopes that nobody saw. Only when he has been left alone for a while. */
  doze: {
    often: 1, alone: 40, long: () => 9,
    run(t, p, { side: s, long: e, at, blink, loose }) {
      const gone = e - 2.7;
      const down = 0.4 * smooth(0.6, 1.8, t) + 0.25 * smooth(2.2, 3, t) + 0.35 * smooth(3.6, 5, t);
      const asleep = down * (1 - smooth(gone, gone + 0.12, t));
      const start = bell(t - gone - 0.2, 0.16);
      p.open *= 1 - Math.min(1, 1.15 * asleep) * 0.97;
      p.nod -= 0.34 * asleep;
      p.roll += s * 0.12 * asleep;
      p.leanZ += 0.05 * asleep;
      p.squash += -0.035 * asleep + 0.07 * start;
      p.breathPace -= 0.45 * asleep;
      p.glow -= 0.3 * asleep;
      p.eyeH += 0.35 * start;
      p.headUp += 0.04 * start;
      at(gone + 0.05, () => loose.push("bellyY", 0.6));
      // Did anyone see that?
      p.gazeX += s * (0.55 * span(t, gone + 0.55, gone + 0.6, gone + 1, gone + 1.05) - 0.55 * span(t, gone + 1.02, gone + 1.08, gone + 1.5, gone + 1.56));
      p.yaw += s * (0.22 * span(t, gone + 0.6, gone + 0.8, gone + 1, gone + 1.2) - 0.22 * span(t, gone + 1.05, gone + 1.3, gone + 1.5, gone + 1.8));
      const smile = span(t, gone + 1.75, gone + 1.95, e - 0.35, e - 0.05);
      p.bend += 1.1 * smile;
      p.open *= 1 - 0.4 * smile;
      p.cheek += smile;
      p.roll -= s * 0.1 * smile;
      at(gone + 1.6, blink);
    },
  },
  /** He does not sit quite right yet: his weight to this side, to that side, and then he lets himself down into it. */
  nestle: {
    often: 1, long: () => 3.1,
    run(t, p, { side: s, at, loose }) {
      const w = s * (span(t, 0, 0.34, 0.36, 0.72) - span(t, 0.42, 0.78, 0.8, 1.16) + 0.6 * span(t, 0.86, 1.18, 1.2, 1.56));
      const late = s * (span(t, 0.1, 0.44, 0.46, 0.82) - span(t, 0.52, 0.88, 0.9, 1.26) + 0.6 * span(t, 0.96, 1.28, 1.3, 1.66));
      const down = span(t, 1.24, 1.62, 2.1, 3);
      p.x += 0.06 * w;
      p.tilt += 0.05 * w;
      p.leanX -= 0.075 * w;
      p.twist += 0.1 * late;
      p.roll += 0.07 * late;
      p.squash += 0.022 * Math.abs(w) - 0.045 * down;
      p.wide += 0.016 * down;
      p.nod -= 0.06 * span(t, 0.05, 0.3, 1.1, 1.5) + 0.03 * down;
      p.gazeY -= 0.3 * span(t, 0.04, 0.1, 1.1, 1.18);
      // There.
      p.open *= 1 - 0.55 * span(t, 1.3, 1.6, 2.2, 2.7);
      p.bend += 0.8 * span(t, 1.3, 1.6, 2.4, 2.9);
      p.cheek += 0.5 * span(t, 1.3, 1.6, 2.4, 2.9);
      at(1.5, () => loose.push("bellyY", -0.5));
    },
  },
  /** It comes from far below, and there is nothing to be done about it. Only when nobody has asked anything for a while. */
  yawn: {
    often: 0.9, alone: 24, long: () => 4.6,
    run(t, p, { hand: h, side: s }) {
      const fill = span(t, 0.2, 1.7, 1.9, 2.6);
      const wide = span(t, 0.9, 1.6, 2.0, 2.45);
      const out = span(t, 2.0, 2.7, 3.0, 4.2);
      const shake = Math.sin((t - 2.9) * TAU * 1.9) * span(t, 2.9, 3.05, 3.4, 3.9);
      hold(p, h, YAWN, span(t, 0.7, 1.35, 2.3, 3.0));
      p.chest += 0.075 * fill - 0.015 * out;
      p.squash += 0.055 * fill - 0.05 * out;
      p.nod += 0.2 * fill + 0.06 * wide - 0.12 * out;
      p.headUp += 0.03 * fill - 0.02 * out;
      p.roll += s * 0.08 * fill;
      p.leanZ += -0.05 * fill + 0.04 * out;
      p.Llift += 0.07 * fill - 0.03 * out;
      p.Rlift += 0.07 * fill - 0.03 * out;
      p.open *= 1 - 0.96 * span(t, 0.7, 1.35, 2.35, 2.75);
      p.cheek += 0.6 * wide;
      p.upper += 0.2 * span(t, 0.1, 0.5, 0.8, 1.2) + 0.16 * span(t, 2.4, 2.8, 3.6, 4.3);
      p.yaw += 0.14 * shake;
    },
  },
  /** Something runs through him, from below to the top, and is gone. */
  shimmy: {
    often: 0.55, long: () => 2.1,
    run(t, p, { side: s }) {
      const much = (u) => span(u, 0, 0.16, 0.5, 1.25);
      const wave = (u) => s * Math.sin(u * TAU * 2.1) * much(u);
      p.turn += 0.1 * wave(t - 0.12);
      p.twist += 0.14 * wave(t - 0.24);
      p.roll += 0.1 * wave(t - 0.4);
      p.yaw += 0.06 * wave(t - 0.42);
      p.squash += -0.04 * bell(t - 0.1, 0.09) + 0.03 * span(t, 0.2, 0.45, 0.8, 1.4);
      p.open *= 1 - 0.8 * span(t, 0.1, 0.22, 0.95, 1.15);
      p.Llift += 0.05 * much(t - 0.2);
      p.Rlift += 0.05 * much(t - 0.2);
      p.bend += 0.6 * span(t, 1.1, 1.3, 1.6, 2.05);
    },
  },
};

/** What each of them does more, and less, than the others. */
export const likes = {
  cairn: { pat: 1.7, hum: 1.5, sigh: 1.4, nestle: 1.8, yawn: 1.3, bounce: 0.5, shimmy: 0.6 },
  veil: { follow: 2.4, tilt: 1.6, pat: 0.3, itch: 0.4, nestle: 0.3, shimmy: 1.6 },
  peach: { wait: 2.4, notice: 1.4, stretch: 0.5, bounce: 0.4, nestle: 1.4 },
  bud: { hum: 1.9, follow: 1.7, bounce: 1.5, sigh: 0.5, shimmy: 1.5 },
  flare: { bounce: 3, notice: 1.6, itch: 1.5, shimmy: 2.4, sigh: 0.2, wait: 0.4, doze: 0, yawn: 0.2, nestle: 0.4 },
  kite: { hand: 2.2, notice: 1.7, hum: 0.4, pat: 0.3, nestle: 0.2, yawn: 0.5 },
  dew: { follow: 2, tilt: 1.8, hum: 1.4, shimmy: 2 },
  puff: { sigh: 2.4, stretch: 2.2, doze: 3, yawn: 3, pat: 1.4, nestle: 1.6, bounce: 0.2 },
  reed: { notice: 2, stretch: 1.7, itch: 1.6, bounce: 1.4, nestle: 0.5 },
  sol: { hum: 1.7, pat: 1.7, tilt: 1.4, nestle: 1.4 },
  drift: { hum: 2.4, follow: 1.6, doze: 2, yawn: 1.8, bounce: 0.3, nestle: 0.4 },
};

/** Which one comes now: not one he has just done, and rather what he likes. `head` leaves out what needs his arms, `polite` whatever
 * you would not do across from somebody who talks to you. */
export function nextMoment(name, rnd, { before = [], quiet = 0, head = false, polite = false } = {}) {
  const list = [];
  let all = 0;
  for (const [k, m] of Object.entries(moments)) {
    if ((polite ? before.at(-1) === k || !POLITE.has(k) : before.includes(k)) || quiet < (m.alone ?? 0) || (head && !HEAD.has(k))) continue;
    const w = m.often * (likes[name]?.[k] ?? 1);
    if (w > 0) list.push([k, (all += w)]);
  }
  const x = rnd() * all;
  return list.find(([, w]) => x <= w)?.[0] ?? null;
}
const POLITE = new Set(["notice", "tilt"]);
const HEAD = new Set(["notice", "tilt", "sigh", "follow", "hum", "doze", "yawn"]);
