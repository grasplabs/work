// What he does. An act is a small function of its own time that moves the pose he is aiming for; his body
// (soul.js) makes the movement of it. So an act says what and when, never how: the weight, the arcs and the
// swinging after come of themselves, and acts can run over one another.
import { TAU, clamp, drift, ease, mix, smooth } from "./math.js";
import { SIDE, flatHands, hold } from "./poses.js";

/** In between a and b, back out between c and d. */
const span = (t, a, b, c, d) => ease((t - a) / (b - a)) * (1 - ease((t - c) / (d - c)));
/** From nought at a to one at b, and there it stays. */
const there = (t, a, b) => ease((t - a) / (b - a));
const bell = (t, w) => Math.exp(-((t / w) ** 2));
const moved = (name, by) => {
  const h = { ...flatHands[name] };
  for (const [k, v] of Object.entries(by)) h[k] += v;
  return h;
};

/** From one turning point to the next, slowing down into each. */
const swing = (t, points) => {
  if (t <= points[0][0]) return points[0][1];
  for (let i = 1; i < points.length; i++) {
    if (t < points[i][0]) return mix(points[i - 1][1], points[i][1], smooth(points[i - 1][0], points[i][0], t));
  }
  return points.at(-1)[1];
};
const OTHER = { L: "R", R: "L" };
const wayOf = (hand) => (hand === "R" ? 1 : -1);
const both = (p, what, much) => {
  hold(p, "L", what, much);
  hold(p, "R", what, much);
};
/** His head moves, and his eyes stay on you as far as they can: so it is said to you. They are all of his face, so they go along for the most part. */
const says = (p, yaw, nod) => {
  p.yaw += yaw;
  p.nod += nod;
  p.gazeX -= 0.7 * yaw;
  p.gazeY -= 0.6 * nod;
};

// Where his hands go in these, worked out once.
const OUT = moved("loose", { x: 0.42, y: 0.02, z: -0.02, ax: 0.45 }); // low and wide: what comes up from here comes up in an arc
const BACK = moved("loose", { x: 0.26, y: 0.06, z: -0.3, ax: 0.24, az: -0.4 });
const WAVES = moved("wave", { x: 0.02, y: 0.02 });
const WIDE = moved("loose", { x: 0.5, y: 0.2, z: -0.06, ax: 0.6, ay: 0.3 });
const CHEERS = moved("up", { x: 0.1, y: -0.02 });
const OPENS = moved("wide", { x: -0.1, y: -0.2 });
const HOLDS = { L: moved("round", { x: -0.12, y: -0.1, z: -0.12, ay: 0.1 }), R: moved("round", { x: -0.12, y: 0.13, z: 0.04, ay: -0.06 }) };
const HOLDSBELLY = moved("belly", { x: -0.2, y: -0.06 }); // one hand, in the middle: two of them would be two round things on him
const SLAPS = moved("loose", { x: 0.12, y: 0.12, z: 0.12, ax: 0.2, ay: 0.3, az: 0.2, open: 0.1 }); // at his side
const HIDES = moved("mouth", { x: -0.02, y: 0.06, ax: -0.2, ay: -0.12 });
const COVERS = flatHands.eyes;
const PEEKS = moved("eyes", { x: 0.36, y: -0.16, ax: 0.2 });
// Held out to be shaken, and seen from the side: straight at you it would be the end of an arm.
const OFFERS = { ...flatHands.offer, x: 1.36, y: 1.02, z: 0.92, ax: 0.9, ay: 0.12, az: 0.42, px: -0.38, py: 0.06, pz: 0.92, ex: 0.6, ey: -1, ez: -0.1, reach: 1.1, curl: 0.08 };
const SHOWS = moved("show", { x: -0.42, y: -0.08, z: 0.28, ax: -0.2, ay: 0.24, az: 0.3, ex: 0.25 }); // near enough to be seen on a small stage as well
const THUMB = { ...flatHands.flex, x: 1.34, y: 1.46, z: 0.92, ax: -0.78, ay: 0.06, az: 0.5, px: -0.5, py: -0.04, pz: -0.84, ex: 1, ey: -0.95, ez: 0, reach: 1.1, curl: 2.5 };
const WAGS = moved("ready", { x: -0.04, y: 0.04, z: 0.12 });
const LOW = moved("loose", { x: 0.3, y: 0.05 });
const AHA = moved("ready", { x: 0.04, y: 0.24, z: -0.12 });
const BOO = moved("ready", { x: 0.22, y: 0.16, z: -0.1, ax: 0.25 });
const FLOATS = moved("flap", { x: 0.02, y: -0.06 });
const HELD = moved("loose", { x: 0.12, y: 0.24, z: 0.3, ay: 0.75, az: 0.55, open: 0.1 });
// Dancing: his hands before him and beside him, and then low and high.
const ACROSS = moved("clasp", { x: 0.14, y: 0.2, z: 0.06, ay: 0.34 });
const ASIDE = moved("flap", { x: 0.12, y: 0.42, z: 0.04, ay: 0.62 });
const HANGS = moved("loose", { x: 0.02, y: -0.04, z: 0.14 });
const DOWN = moved("loose", { x: 0.26, y: 0.16, z: 0.1, ax: 0.3, ay: 0.3 });
const HIGH = moved("wave", { x: -0.04, y: 0.14 });
const STEP = 1.12; // seconds from the one side to the other and back
const ROUND = 1.9; // and how long he takes to go all the way round
const PUMP = [[0, 0], [0.17, 1], [0.4, -0.95], [0.63, 0.8], [0.85, -0.6], [1.06, 0.32], [1.26, 0]];

/** So many steps from a, each `long` seconds: how far along he is, from 0 to 1. With every step he goes, and nearly stands. */
const steps = (t, a, long, n) => {
  const x = clamp((t - a) / long, 0, n);
  const i = Math.min(n - 1, Math.floor(x));
  return (i + mix(x - i, smooth(0, 1, x - i), 0.6)) / n;
};
/** And which way his weight is while he steps: 1, -1, 1. */
const stepping = (t, a, long, n) => {
  const x = clamp((t - a) / long, 0, n);
  return Math.sin(x * Math.PI) * smooth(0, 0.3, x) * smooth(n, n - 0.3, x);
};

/** A wave after a real one: out wide, in once and slowly, and then shorter and quicker until it is gone. 1 is out, -1 is in. */
const WAVE = [[0, 0.2], [0.22, 1], [0.54, -0.95], [0.82, 0.95], [1.07, -0.8], [1.3, 0.65], [1.51, -0.42], [1.72, 0.16], [1.96, 0]];
const YES = [[0, 0], [0.14, 0.32], [0.42, -1], [0.7, 0.14], [0.98, -0.7], [1.34, 0]];
const NO = [[0, 0], [0.21, 0.85], [0.54, -1], [0.85, 0.85], [1.13, -0.55], [1.38, 0.2], [1.6, 0]];

/**
 * Each: how long it takes, which feeling goes with it, and `run(t, pose, me)`. `me.hop(speed)` takes him off
 * the ground, `me.at(t, f)` runs f once at that moment, me.side is 1 or -1. again: asked once more while he is at it he goes on from this moment.
 */
export const acts = {
  // Timed after a real one: the hand first swings wide and low, sweeps in once, slowly, and then beats
  // faster and faster until it is gone. Nobody waves like a metronome.
  wave: {
    long: 3.1, feeling: "happy",
    run(t, p, me) {
      const h = me.hand, H = SIDE[h], s = wayOf(h);
      const dip = span(t, 0, 0.12, 0.14, 0.42);
      const on = span(t, 0.14, 0.52, 2.36, 2.86);
      const beat = swing(t - 0.52, WAVE) * on;
      const late = swing(t - 0.66, WAVE) * on; // the rest of him hears of it a little later
      hold(p, OTHER[h], "rest", 1);
      hold(p, h, "rest", there(t, 2.4, 2.8));
      hold(p, h, OUT, span(t, 0, 0.1, 0.2, 0.46));
      hold(p, h, WAVES, on);
      p[H.x] += 0.39 * beat - 0.08 * beat * beat; // never quite stretched
      p[H.y] -= 0.13 * beat * beat;
      p[H.ax] += 0.8 * beat;
      p[H.lift] += 0.07 * on;
      // His weight goes over to the other side, so that there is room for it, and rocks along.
      p.x -= s * 0.05 * on;
      p.tilt -= s * 0.02 * on;
      p.leanX += s * (0.05 * dip - 0.075 * on + 0.04 * late);
      p.twist += s * 0.05 * late;
      p.roll += s * (0.03 * dip - 0.12 * on + 0.075 * late);
      p.squash += 0.03 * on - 0.055 * dip;
      p.nod += 0.05 * on - 0.06 * dip;
      p.gazeX *= 1 - on;
      p.yaw *= 1 - 0.7 * on;
    },
  },
  // Down with all of him, and up with everything he has. He lands, his arms come down with him, and up it goes again.
  cheer: {
    long: 3.0, feeling: "happy",
    run(t, p, me) {
      const HOP = 0.5, AGAIN = 1.49;
      const crouch = span(t, -0.02, 0.28, 0.29, 0.57);
      // His arms go before he does: out and low while he crouches, and from there up in one long bow, evenly; they take him along.
      const swung = span(t, -0.08, 0.2, 0.2, 0.41);
      const on = clamp((t - 0.05) / 1) * (1 - there(t, 2.2, 2.74));
      const land = bell(t - HOP - 0.68, 0.13) + 0.6 * bell(t - AGAIN - 0.48, 0.13);
      const rock = Math.sin((t - 1.6) * TAU * 0.85) * span(t, 1.55, 1.95, 2.15, 2.65);
      me.at(HOP, () => me.hop(3.1));
      me.at(AGAIN, () => me.hop(2));
      both(p, "rest", there(t, 2.22, 2.72));
      both(p, WIDE, swung);
      both(p, CHEERS, on);
      for (const s of ["L", "R"]) {
        const H = SIDE[s], w = wayOf(s);
        p[H.x] += (0.12 * land + 0.12 * w * rock) * on;
        p[H.y] -= (0.3 * land + 0.05 * w * rock) * on;
        p[H.ax] += 0.4 * w * rock;
        p[H.lift] += 0.09 * on - 0.05 * crouch;
      }
      p.squash -= 0.155 * crouch;
      p.leanZ += 0.1 * crouch - 0.05 * on;
      p.nod += -0.16 * crouch + 0.18 * on - 0.12 * land;
      p.open *= 1 - 0.6 * crouch;
      p.leanX += 0.06 * rock;
      p.roll += 0.1 * Math.sin((t - 1.72) * TAU * 0.85) * span(t, 1.55, 1.95, 2.15, 2.6);
    },
  },
  wink: {
    long: 1.8,
    run(t, p, me) {
      const s = wayOf(me.hand);
      const on = span(t, 0, 0.3, 1.05, 1.6);
      const shut = span(t, 0.3, 0.42, 0.86, 1.04);
      p[`wink${me.hand}`] += shut;
      // The cheek pushes up from below, and his head goes along with it.
      p.cheek += 0.8 * span(t, 0.24, 0.42, 0.92, 1.35);
      p.lower += 0.12 * span(t, 0.24, 0.42, 0.92, 1.35);
      p.bend += 0.5 * span(t, 0.3, 0.5, 1.15, 1.6);
      p.roll += s * (0.13 * on + 0.07 * shut);
      p.nod += 0.04 * on - 0.09 * shut;
      p.leanZ += 0.05 * on;
      p.leanX += s * (0.03 * on + 0.02 * shut);
      p.squash -= 0.02 * shut;
      p.eyeH += 0.07 * on;
    },
  },
  // Yes, yes: with all of him, and his thumb up. He draws himself up, and his shoulders go down with his head; and up comes his hand.
  nod: {
    long: 2.1,
    run(t, p, me) {
      const h = me.hand, H = SIDE[h], s = wayOf(h);
      const n = swing(t, YES);
      const late = swing(t - 0.08, YES);
      const last = swing(t - 0.15, YES);
      const hand = span(t, 0.06, 0.5, 1.46, 1.96);
      says(p, 0, 0.6 * n);
      p.headUp += 0.05 * n;
      p.headZ -= 0.06 * n;
      p.leanZ -= 0.12 * late;
      p.squash += 0.05 * late;
      p.Llift += 0.05 * late;
      p.Rlift += 0.05 * late;
      hold(p, h, THUMB, hand);
      // It comes up past where it stays, and says yes once more with his head.
      p[H.y] += (0.1 * bell(t - 0.62, 0.16) + 0.1 * swing(t - 0.12, YES) * there(t, 0.6, 0.8)) * hand;
      p[H.z] += 0.12 * bell(t - 0.66, 0.2) * hand;
      p.leanX += s * 0.035 * hand;
      p.roll += s * 0.07 * hand;
      // The deep one with his eyes shut, and then he is glad about it.
      p.open *= 1 - 0.9 * span(t, 0.26, 0.4, 0.5, 0.64);
      const glad = span(t, 0.56, 0.8, 1.5, 1.95);
      p.bend += 1.1 * glad;
      p.open *= 1 - 0.4 * glad;
      p.cheek += 0.7 * glad;
      me.at(0.42, () => me.ripple(0.3));
    },
  },
  // No, no: his head, and a hand that says the same.
  no: {
    long: 2.0,
    run(t, p, me) {
      const h = me.hand, H = SIDE[h], s = wayOf(h);
      const n = s * swing(t, NO);
      const late = s * swing(t - 0.08, NO);
      const on = span(t, 0, 0.18, 1.25, 1.65);
      const hand = span(t, 0, 0.4, 1.36, 1.86);
      says(p, 0.5 * n, -0.05 * on);
      hold(p, h, WAGS, hand);
      p[H.x] -= 0.15 * s * late * hand;
      p[H.ax] -= 0.55 * s * late * hand;
      p[H.lift] += 0.04 * hand;
      p.roll += 0.05 * n;
      p.twist += 0.14 * late;
      p.leanX -= 0.035 * late + 0.02 * s * on;
      p.leanZ -= 0.04 * on;
      // With his eyes shut, and then he looks whether you have heard it.
      p.open *= 1 - 0.95 * span(t, 0.1, 0.26, 1.02, 1.2);
      p.squash -= 0.015 * on;
    },
  },
  // Up go his shoulders, and his head goes down between them. He looks aside for it, and then at you: no idea.
  shrug: {
    long: 2.3, feeling: "unsure",
    run(t, p, me) {
      const dip = span(t, 0, 0.12, 0.14, 0.34);
      const on = span(t, 0.12, 0.36, 1.3, 1.72);
      const more = bell(t - 0.92, 0.14);
      const aside = span(t, 0.16, 0.24, 0.72, 0.8);
      both(p, "rest", 1);
      both(p, "loose", dip);
      both(p, "shrug", on);
      for (const s of ["L", "R"]) p[SIDE[s].lift] += (0.17 + 0.05 * more) * on - 0.05 * dip;
      p.squash += 0.03 * on - 0.05 * dip - 0.03 * span(t, 1.4, 1.7, 1.75, 2.2);
      p.headUp -= 0.06 * on;
      p.leanX -= me.side * 0.05 * on;
      p.roll += me.side * (0.24 * on + 0.03 * more);
      p.nod += 0.07 * on;
      p.gazeX += me.side * 0.6 * aside;
      p.gazeY += 0.35 * aside;
      p.yaw += me.side * 0.12 * aside;
      p.slant -= 0.2 * on;
      p.eyeH += 0.06 * on;
    },
  },
  // First to his heart, and then out and open to where it is. He looks there before his hand does, and at you when it is there.
  show: {
    long: 3.0, feeling: "proud",
    run(t, p, me) {
      const h = me.hand, H = SIDE[h], s = wayOf(h);
      const coil = span(t, 0, 0.24, 0.26, 0.5);
      const on = span(t, 0.28, 0.6, 2.1, 2.6);
      const more = bell(t - 1.42, 0.2);
      const eyes = span(t, 0.02, 0.1, 1.16, 1.24);
      hold(p, OTHER[h], "rest", Math.max(1 - there(t, 0, 0.3), there(t, 2.1, 2.5)));
      hold(p, h, "rest", there(t, 2.15, 2.6));
      hold(p, h, "heart", coil);
      hold(p, h, SHOWS, on);
      p[H.y] += 0.1 * more * on;
      p[H.x] += 0.05 * more * on;
      p[H.lift] += 0.05 * on;
      p.gazeX += s * 0.45 * eyes;
      p.yaw += s * 0.42 * span(t, 0.08, 0.4, 1.2, 1.6);
      p.x -= s * 0.1 * on;
      p.turn += s * (-0.14 * coil + 0.12 * on);
      p.leanX += s * (-0.07 * coil + 0.05 * on + 0.02 * more);
      p.squash += -0.05 * coil + 0.03 * on + 0.015 * more;
      p.roll += s * (-0.05 * coil + 0.08 * on - 0.08 * span(t, 1.2, 1.6, 2.1, 2.5));
      p.nod -= 0.05 * span(t, 1.36, 1.5, 1.52, 1.8);
      p.bend += 0.7 * span(t, 1.25, 1.45, 2.2, 2.6);
    },
  },
  // The tip of a mitt at his temple, and his eyes go looking for it: up there, over there. And then he has it.
  think: {
    long: 4.9, feeling: "curious",
    run(t, p, me) {
      const h = me.hand, H = SIDE[h], s = wayOf(h);
      const on = span(t, 0.02, 0.48, 3.08, 3.36);
      const aha = span(t, 3.1, 3.3, 3.95, 4.45);
      const up = span(t, 0.26, 0.34, 1.66, 1.74);
      const over = span(t, 1.72, 1.8, 2.96, 3.04);
      const taps = bell(t - 1.12, 0.08) + bell(t - 1.42, 0.08) + bell(t - 2.42, 0.08);
      both(p, "rest", 1);
      hold(p, OTHER[h], "hips", span(t, 0.02, 0.4, 3.35, 3.95));
      hold(p, h, "temple", on);
      hold(p, h, AHA, aha);
      p[H.x] += 0.11 * taps * on;
      p[H.ax] += 0.3 * taps * on;
      // He leans his head into his hand, and all of him goes a little to the other side.
      p.roll += s * (0.2 * on - 0.05 * over - 0.06 * aha);
      p.leanX += (-0.045 * s + 0.028 * Math.sin(t * 1.5)) * on;
      p.yaw += s * (-0.22 * up + 0.2 * over);
      p.nod += 0.17 * up + 0.12 * over + 0.05 * aha;
      p.gazeX += s * (-0.42 * up + 0.42 * over);
      p.gazeY += 0.75 * up + 0.6 * over;
      p.lower += 0.14 * on;
      p.eyeH += 0.24 * aha;
      p.headUp += 0.05 * bell(t - 3.32, 0.14);
      p.squash += -0.045 * bell(t - 3.1, 0.09) + 0.045 * aha;
      p.leanZ -= 0.05 * aha;
      p.heart += 0.6 * aha;
      p.glow += 0.25 * aha;
      me.at(1.7, me.blink);
      me.at(3.16, () => me.ripple(0.55));
    },
  },
  // Also after a real one: the arms go out, and keep on rising while he holds them there, until they close. The one arm is there
  // before the other, his head goes to that side, and he stays like that and rocks a little. Nobody lets go of a hug at once.
  hug: {
    long: 5.0, feeling: "happy",
    run(t, p, me) {
      const dip = span(t, 0, 0.12, 0.14, 0.38);
      const open = span(t, 0.08, 0.46, 1.3, 1.6);
      const rise = there(t, 0.36, 1.32);
      const on = span(t, 1.32, 1.74, 3.6, 4.15);
      const tight = span(t, 1.7, 2.05, 2.3, 2.7) + 0.85 * span(t, 2.78, 3.08, 3.2, 3.6);
      const much = span(t, 1.8, 2.3, 3.3, 3.95);
      const sway = Math.sin((t - 1.95) * TAU * 0.46) * much;
      const late = Math.sin((t - 2.15) * TAU * 0.46) * much;
      const w = me.side;
      both(p, "rest", Math.max(1 - there(t, 0, 0.12), there(t, 3.7, 4.2)));
      ["L", "R"].forEach((k, i) => {
        const H = SIDE[k];
        const first = (i ? 1 : -1) === w ? 0 : 0.09;
        const shut = span(t, 1.28 + first, 1.72 + first, 3.62 + first, 4.2 + first);
        hold(p, k, OPENS, open);
        p[H.y] += (0.36 * rise - 0.06 * dip) * open;
        p[H.x] += 0.08 * rise * open;
        hold(p, k, LOW, 0.7 * span(t, 3.6 + first, 3.95 + first, 4.0 + first, 4.5 + first));
        hold(p, k, HOLDS[(i ? 1 : -1) === w ? "L" : "R"], shut);
        p[H.z] -= 0.1 * tight * shut;
        p[H.x] -= 0.06 * tight * shut;
        p[H.lift] += 0.04 * open + 0.05 * rise * open + (0.05 + 0.04 * tight) * shut;
      });
      p.chest += 0.085 * open * mix(0.5, 1, rise) - 0.02 * tight;
      p.squash += -0.05 * dip + 0.055 * open * rise - 0.065 * tight * on;
      p.leanZ += -0.1 * open * rise + 0.13 * on + 0.02 * tight;
      p.nod += -0.05 * dip + 0.17 * open * rise - 0.2 * on;
      p.roll += w * (0.05 * open * rise + 0.2 * on + 0.09 * late);
      p.x += 0.05 * w * sway;
      p.leanX += w * (0.03 * on + 0.075 * sway);
      p.tilt += 0.03 * w * sway;
      p.heart += 0.9 * on;
      p.glow -= 0.1 * on;
      me.at(1.78, () => me.ripple(0.75));
      me.at(2.95, () => me.ripple(0.5));
    },
  },
  // He breathes in, throws his head back, and then it takes all of him: his belly shakes, he folds over it, and comes up again.
  laugh: {
    long: 3.5, feeling: "happy",
    run(t, p, me) {
      const back = span(t, 0, 0.26, 1.05, 1.55);
      const fold = span(t, 1.1, 1.65, 2.25, 2.85);
      const on = span(t, 0.04, 0.34, 2.4, 2.85);
      // Quick at first, slower and smaller as he runs out of breath.
      const much = there(t, 0.18, 0.36) * Math.exp(-Math.max(0, t - 0.5) * 0.5) * (1 - there(t, 2.1, 2.7));
      const beat = TAU * (3.45 * t - 0.27 * t * t);
      const ha = Math.sin(beat) * much;
      const after = Math.sin(beat - 1.2) * much;
      both(p, "rest", 1);
      // One hand holds his belly, and with the other he slaps his side, at every second laugh.
      const h = me.hand, H = SIDE[h], O = SIDE[OTHER[h]];
      const slap = (0.5 - 0.5 * Math.cos(beat / 2 - 0.4)) * there(t, 0.12, 0.5) * (1 - 0.5 * there(t, 1.4, 2.4));
      hold(p, OTHER[h], HOLDSBELLY, on);
      hold(p, h, SLAPS, on);
      p[O.y] += 0.05 * after;
      p[H.y] += 0.52 * slap * on;
      p[H.x] += 0.14 * slap * on;
      p[H.ax] += 0.5 * slap * on;
      p[H.ay] += 1.1 * slap * on;
      p.Llift += 0.07 * after;
      p.Rlift += 0.07 * after;
      p.squash += 0.05 * span(t, 0, 0.16, 0.2, 0.4) + 0.095 * ha - 0.03 * fold;
      p.leanZ += -0.13 * back + 0.17 * fold + 0.03 * after;
      p.nod += 0.36 * back - 0.2 * fold + 0.1 * after;
      p.headUp += 0.02 * after;
      p.roll += 0.05 * Math.sin(t * 3.1) * on;
      p.leanX += 0.045 * Math.sin(t * 2.7) * on;
      me.at(0.3, () => me.ripple(0.6, "belly"));
      me.at(0.86, () => me.ripple(0.45, "belly"));
      me.at(1.45, () => me.ripple(0.3, "belly"));
    },
  },
  // Nobody there. One eye, to see whether you are looking. And there he is!
  peek: {
    long: 3.5, feeling: "shy",
    run(t, p, me) {
      const on = span(t, 0, 0.4, 1.6, 1.82);
      const boo = span(t, 1.6, 1.82, 2.65, 3.15);
      const one = span(t, 0.86, 1.04, 1.32, 1.48);
      const s = wayOf(me.hand);
      both(p, "rest", there(t, 2.7, 3.1));
      both(p, COVERS, on);
      hold(p, me.hand, PEEKS, one * on);
      both(p, BOO, boo);
      const his = mix(1, 0.25, on);
      p.turn *= his;
      p.yaw *= his;
      p.roll = p.roll * his + s * 0.14 * one;
      p.gazeX *= 1 - on;
      p.gazeY *= 1 - on;
      p.nod += -0.1 * on + 0.06 * one + 0.1 * boo;
      p.squash += -0.05 * on - 0.05 * bell(t - 1.56, 0.08) + 0.05 * boo;
      p.leanZ += 0.04 * on - 0.05 * boo;
      p.eyeH += 0.3 * bell(t - 1.8, 0.16);
      p.open += 0.5 * bell(t - 1.8, 0.16);
      me.at(1.6, () => {
        me.feel("happy");
        me.hop(1.7);
      });
    },
  },
  // He draws himself up, and then his head goes first. It also comes up last, and then he looks at you.
  bow: {
    long: 3.0,
    run(t, p, me) {
      const h = me.hand;
      const on = span(t, 0.22, 0.78, 1.28, 1.95);
      hold(p, h, "heart", span(t, 0, 0.36, 1.75, 2.3));
      hold(p, OTHER[h], BACK, 0.75 * span(t, 0.16, 0.6, 1.5, 2.1));
      p.squash += 0.035 * span(t, 0, 0.14, 0.18, 0.5) - 0.03 * on;
      p.leanZ += 0.52 * on - 0.07 * span(t, 0, 0.16, 0.18, 0.44);
      p.nod += 0.08 * span(t, 0, 0.12, 0.12, 0.3) - 0.38 * span(t, 0.16, 0.66, 1.46, 2.1);
      p.open *= 1 - 0.95 * span(t, 0.34, 0.52, 1.5, 1.72);
      const glad = span(t, 1.8, 2.05, 2.4, 2.9);
      p.bend += 0.9 * glad;
      p.open *= 1 - 0.35 * glad;
      p.cheek += 0.7 * glad;
    },
  },
  // A hand on his heart, and the other already open to you. He bows over it, and then what he had there comes to you as well.
  thanks: {
    long: 3.3, feeling: "happy",
    run(t, p, me) {
      const h = me.hand, s = wayOf(h);
      const on = span(t, 0, 0.42, 1.76, 2.2);
      const nod = span(t, 0.6, 1.0, 1.36, 1.8);
      const gives = span(t, 1.76, 2.2, 2.46, 2.95);
      both(p, "rest", 1);
      hold(p, OTHER[h], "gives", span(t, 0.1, 0.62, 2.5, 3.0) * mix(0.72, 1, gives));
      hold(p, h, "thanks", on);
      hold(p, h, "gives", gives);
      p[SIDE[h].lift] += 0.05 * on;
      p.squash += -0.045 * span(t, 0, 0.12, 0.14, 0.4) + 0.015 * on - 0.03 * nod + 0.03 * gives;
      p.leanZ += 0.03 * on + 0.19 * nod + 0.05 * gives;
      p.leanX += s * 0.04 * on;
      p.nod += 0.03 * on - 0.32 * nod + 0.06 * gives;
      p.roll += s * (0.09 * on + 0.03 * gives);
      p.chest += 0.03 * gives;
      p.open *= 1 - 0.9 * nod;
      p.heart += 0.8 * on + 0.5 * gives;
      me.at(0.46, () => me.ripple(0.45));
      me.at(1.86, () => me.ripple(0.55));
    },
  },
  // He holds out a hand; you may shake it.
  shake: {
    long: 3.3, feeling: "happy",
    run(t, p, me) {
      const h = me.hand, H = SIDE[h], s = wayOf(h);
      const on = span(t, 0.1, 0.5, 2.36, 2.8);
      const pump = swing(t - 1.0, PUMP) * on;
      const late = swing(t - 1.09, PUMP) * on;
      hold(p, OTHER[h], "rest", 1);
      hold(p, h, "rest", there(t, 2.4, 2.85));
      hold(p, h, LOW, span(t, 0, 0.12, 0.2, 0.42));
      hold(p, h, OFFERS, on);
      p[H.y] += 0.24 * pump;
      p[H.az] += 0.1 * pump;
      p[H.ay] += 0.3 * pump;
      p[H.lift] += 0.05 * on + 0.06 * late;
      // Half a step aside, so that there is room for you.
      p.x -= s * 0.15 * on;
      p.turn += s * 0.1 * on;
      p.yaw += s * 0.06 * on;
      p.twist += s * 0.1 * on;
      p.leanZ += 0.07 * on;
      p.leanX += s * 0.05 * on;
      p.squash += -0.045 * span(t, 0, 0.12, 0.14, 0.4) + 0.035 * late;
      p.roll += s * 0.07 * on;
      p.nod += 0.03 * on + 0.09 * late;
      p.gazeX *= 1 - on;
    },
  },
  // One hand on his hip, and the other arm shows what it can do. First it swings out and down. He looks at it, and then at you.
  flex: {
    long: 3.6, feeling: "proud",
    run(t, p, me) {
      const h = me.hand, H = SIDE[h], s = wayOf(h);
      const out = span(t, 0, 0.14, 0.26, 0.5);
      const on = span(t, 0.24, 0.6, 2.62, 3.1);
      const pulse = span(t, 0.98, 1.2, 1.3, 1.58) + span(t, 1.66, 1.9, 2.02, 2.4);
      const looks = span(t, 0.42, 0.52, 1.78, 1.86);
      hold(p, OTHER[h], "rest", there(t, 2.7, 3.1));
      hold(p, h, "rest", Math.max(1 - there(t, 0, 0.1), there(t, 2.66, 3.1)));
      hold(p, h, OUT, out);
      hold(p, h, "flex", on);
      p[H.y] += 0.1 * pulse * on;
      p[H.x] -= 0.12 * pulse * on;
      p[H.ax] -= 0.3 * pulse * on;
      p[H.lift] += (0.05 + 0.07 * pulse) * on;
      p.yaw += s * 0.3 * span(t, 0.48, 0.85, 1.84, 2.2);
      p.gazeX += s * 0.35 * looks;
      p.roll += s * (-0.17 * on + 0.1 * span(t, 1.9, 2.25, 2.6, 3));
      p.leanX -= s * (0.08 * on + 0.03 * pulse);
      p.tilt -= s * 0.015 * on;
      p.twist += s * 0.09 * pulse;
      p.chest += 0.03 * on + 0.03 * pulse;
      p.squash += 0.035 * pulse - 0.06 * out;
      p.nod += 0.06 * pulse;
      p.open *= 1 - 0.4 * pulse * looks;
      me.at(1.1, () => me.ripple(0.55));
      me.at(1.8, () => me.ripple(0.45));
    },
  },
  // All the way round, and he takes his time for it. He looks where he is going, his arms float out, and his coat comes after.
  spin: {
    long: 3.6, feeling: "happy",
    run(t, p, me) {
      const w = me.side;
      const wind = span(t, 0, 0.26, 0.3, 0.62);
      const u = clamp((t - 0.36) / ROUND);
      const go = mix(u, smooth(0, 1, u), 0.8);
      const fast = Math.sin(u * Math.PI) ** 0.8;
      const end = bell(t - ROUND - 0.5, 0.17);
      const arms = span(t, 0.22, 0.7, ROUND + 0.55, ROUND + 1.0);
      both(p, "rest", Math.max(1 - there(t, 0, 0.1), there(t, ROUND + 0.6, ROUND + 1.0)));
      both(p, LOW, 0.6 * wind);
      both(p, FLOATS, arms);
      for (const k of ["L", "R"]) {
        const H = SIDE[k], s = wayOf(k);
        p[H.y] += 0.24 * fast * arms;
        p[H.ay] += 0.35 * fast * arms;
        // They trail behind, and swing past when he stands.
        p[H.z] += s * w * (0.34 * fast - 0.42 * end) * arms;
        p[H.x] += 0.06 * end * arms;
      }
      p.turn += w * (-0.34 * wind + TAU * go);
      p.twist -= w * 0.1 * wind;
      p.yaw += w * (0.12 * wind + 0.42 * span(t, 0.3, 0.52, 0.8, 1.15) + 0.3 * span(t, ROUND - 0.25, ROUND + 0.05, ROUND + 0.3, ROUND + 0.65));
      p.squash += -0.085 * wind + 0.055 * fast - 0.05 * end;
      p.leanX += w * 0.05 * fast;
      p.roll += w * 0.08 * Math.sin((t - ROUND - 0.4) * 4.2) * span(t, ROUND + 0.35, ROUND + 0.6, ROUND + 0.8, ROUND + 1.3);
      p.open *= 1 - 0.4 * fast;
      me.turned(w, u >= 1 && t >= ROUND + 0.45);
    },
  },
  // He comes closer to look at you, his weight from one side to the other with every step; his head goes first, and to one side.
  closer: {
    long: 3.9, feeling: "curious",
    run(t, p, me) {
      const w = me.side;
      const tip = span(t, 0, 0.4, 2.35, 2.9);
      const on = steps(t, 0.16, 0.36, 3) - steps(t, 2.5, 0.34, 3);
      const go = stepping(t, 0.16, 0.36, 3) + stepping(t, 2.5, 0.34, 3);
      const near = span(t, 0.7, 1.3, 2.2, 2.6);
      both(p, "rest", 1);
      p.roll += w * (0.24 * tip + 0.06 * near) - 0.07 * w * go;
      p.z += 2.3 * on;
      p.tilt += 0.055 * w * go;
      p.leanX -= 0.05 * w * go;
      p.leanZ += 0.13 * near + 0.05 * span(t, 0, 0.2, 0.5, 1.0) - 0.07 * span(t, 2.35, 2.6, 2.9, 3.4);
      p.nod += 0.08 * near;
      p.headZ += 0.05 * near;
      p.eyeH += 0.15 * near;
      p.eyeW += 0.08 * near;
      p.gazeX *= 1 - tip;
      p.squash += 0.02 * near - 0.022 * Math.abs(go);
      me.at(0.9, me.blink); // on the way, and not when he is there
    },
  },
  // Up, round, over there, and back: every turn out is quicker than the one home.
  look: {
    long: 5.2, feeling: "curious",
    run(t, p, me) {
      const up = span(t, 0, 0.36, 1.4, 1.8);
      const a = span(t, 1.8, 2.1, 2.62, 2.95);
      const b = span(t, 2.66, 3.02, 3.5, 3.85);
      const c = span(t, 3.56, 3.88, 4.25, 4.7);
      const s = me.side;
      both(p, "rest", 1);
      p.gazeX += s * (0.35 * span(t, 1.76, 1.83, 2.58, 2.64) - 0.4 * span(t, 2.64, 2.71, 3.46, 3.52) + 0.35 * span(t, 3.54, 3.6, 4.14, 4.22));
      p.gazeY += 0.5 * span(t, 0, 0.07, 1.34, 1.42);
      p.yaw += s * (0.12 * up + 0.56 * a - 0.68 * b + 0.52 * c);
      p.nod += 0.32 * up + 0.05 * (a + c);
      p.roll += s * (0.07 * a - 0.09 * b + 0.06 * c) - 0.1 * up;
      p.twist += s * (0.13 * a - 0.17 * b + 0.12 * c);
      p.turn += s * (0.05 * a - 0.07 * b + 0.04 * c);
      p.leanX += s * (0.04 * a - 0.055 * b + 0.04 * c);
      p.squash += 0.025 * up;
      p.leanZ -= 0.04 * up;
      p.headUp += 0.02 * up;
    },
  },
  // His weight goes from one side to the other, his chest comes after it and his head last, and he is down on every step. First his arms
  // swing along with him; then he goes all the way round; and then up they go, one after the other.
  dance: {
    long: 6.3, feeling: "happy",
    run(t, p, me) {
      const w = me.side;
      // In eighths of the whole, as music goes: three for his hips, three for the turn, two for his arms. v: which way he turns.
      const TURNS = 1.5 * STEP + 0.1, LONG = 1.5 * STEP, UP = TURNS + LONG, v = -w;
      const on = span(t, 0, 0.4, 4.84, 5.36);
      const end = span(t, 4.84, 5.36, 5.5, 6.05);
      const out = span(t, TURNS - 0.3, TURNS + 0.15, UP - 0.3, UP + 0.5); // round, with his arms out
      const low = on * (1 - there(t, TURNS - 0.3, TURNS + 0.15));
      const up = on * there(t, UP - 0.3, UP + 0.5);
      const b = (t * TAU) / STEP;
      const s = w * Math.sin(b);
      const late = w * Math.sin(b - 0.55);
      const last = w * Math.sin(b - 1.1);
      const sways = on * (1 - 0.8 * out);
      const u = clamp((t - TURNS) / LONG);
      const round = mix(u, smooth(0, 1, u), 0.6);
      const fast = Math.sin(u * Math.PI) ** 0.8;
      both(p, "rest", Math.max(1 - there(t, 0, 0.1), there(t, 5.5, 5.95)));
      for (const k of ["L", "R"]) {
        const H = SIDE[k], side = wayOf(k);
        const his = 0.5 + 0.5 * side * late; // 1: he swings to that side
        hold(p, k, ACROSS, low);
        hold(p, k, ASIDE, low * his);
        hold(p, k, HANGS, 3.6 * his * (1 - his) * low); // like a pendulum: low in the middle
        hold(p, k, FLOATS, out);
        p[H.y] += 0.2 * fast * out;
        p[H.x] -= 0.4 * out; // nearer to him, or his hands fly by too fast
        p[H.z] += side * v * 0.1 * fast * out;
        hold(p, k, DOWN, up);
        hold(p, k, HIGH, up * his);
        p[H.lift] += 0.07 * his * up;
      }
      both(p, OPENS, end);
      p.x += 0.27 * s * sways;
      p.tilt -= 0.05 * s * sways;
      p.leanX += (0.2 * late - 0.02 * s) * sways;
      p.twist += 0.19 * late * sways;
      p.roll -= 0.2 * last * sways;
      p.yaw += 0.12 * last * sways;
      p.gazeX -= 0.2 * last * sways;
      // Down on the step, and up between two of them.
      p.squash += (0.068 * Math.cos(2 * b - 0.5) - 0.02) * on * (1 - 0.5 * out) - 0.06 * bell(t - 4.84, 0.09) + 0.03 * end + 0.03 * fast;
      p.nod += 0.08 * Math.cos(2 * b - 1.1) * on + 0.1 * end;
      p.leanZ -= 0.05 * end;
      p.turn += v * (TAU * round - 0.26 * span(t, TURNS - 0.34, TURNS - 0.04, TURNS, TURNS + 0.3));
      p.yaw += v * (0.4 * span(t, TURNS - 0.05, TURNS + 0.16, TURNS + 0.42, TURNS + 0.75) + 0.25 * span(t, UP - 0.25, UP, UP + 0.2, UP + 0.5));
      me.turned(v, u >= 1 && t >= UP + 0.3);
      for (let i = 0; i < 9; i++) me.at((0.25 + 0.5 * i) * STEP, () => me.ripple(0.26));
      me.at(4.88, () => me.hop(1.9));
    },
  },
  // Small things he does of himself.
  glance: {
    long: 1.8,
    run(t, p, me) {
      p.gazeX += me.side * 0.32 * span(t, 0, 0.06, 1.02, 1.1);
      p.yaw += me.side * 0.36 * span(t, 0.05, 0.34, 1.08, 1.5);
      p.roll += me.side * 0.05 * span(t, 0.1, 0.4, 1, 1.5);
      p.twist += me.side * 0.06 * span(t, 0.15, 0.5, 1.1, 1.6);
    },
  },
  sigh: {
    long: 3.3,
    run(t, p) {
      const fill = span(t, 0, 0.95, 1.05, 1.75);
      const out = span(t, 1.1, 1.75, 2.1, 3.2);
      p.chest += 0.06 * fill - 0.014 * out;
      p.squash += 0.032 * fill - 0.045 * out;
      p.headUp += 0.025 * fill - 0.025 * out;
      p.nod += 0.09 * fill - 0.11 * out;
      p.leanZ += -0.03 * fill + 0.03 * out;
      p.Llift += 0.05 * fill - 0.02 * out;
      p.Rlift += 0.05 * fill - 0.02 * out;
      p.open *= 1 - 0.85 * span(t, 0.95, 1.2, 1.7, 2.05);
    },
  },
  fidget: {
    long: 2.7,
    run(t, p, me) {
      const h = me.hand, H = SIDE[h], s = wayOf(h);
      const on = span(t, 0, 0.45, 1.75, 2.35);
      const sees = span(t, 0.22, 0.3, 1.6, 1.68);
      const head = span(t, 0.24, 0.6, 1.62, 2.05);
      hold(p, h, HELD, on);
      p.gazeX += s * 0.34 * sees;
      p.gazeY -= 0.4 * sees;
      p.yaw += s * 0.26 * head;
      p.nod -= 0.2 * head;
      p[H.curl] += 0.55 * swing(t - 0.75, [[0, 0], [0.22, 1], [0.46, 0], [0.7, 0.9], [0.95, 0]]);
    },
  },
  // Touched: he gives way, tucks in his arms, and it runs all through him.
  giggle: {
    long: 2.1, feeling: "happy", again: 0.5,
    run(t, p, me) {
      const away = me.from ?? 0;
      const on = span(t, 0, 0.18, 1.0, 1.6);
      const much = Math.exp(-t * 1.6) * there(t, 0.02, 0.12);
      const shake = Math.sin(t * TAU * 4.1) * much;
      // The hand on that side goes where he was touched, and with the other he hides his laugh.
      const [near, far] = away > 0 ? ["R", "L"] : ["L", "R"];
      const hides = span(t, 0, 0.44, 1.35, 1.85);
      both(p, "rest", 1);
      hold(p, near, "belly", 0.85 * on);
      hold(p, far, HIDES, hides);
      p.leanX -= 0.15 * away * on - 0.05 * shake;
      p.twist += 0.1 * Math.sin(t * TAU * 4.1 - 0.9) * much;
      p.squash += -0.09 * bell(t - 0.09, 0.07) + 0.075 * Math.sin(t * TAU * 4.1 + 0.9) * much;
      p.roll += 0.14 * away * on;
      p.nod -= 0.09 * on;
      p.Llift += 0.06 * on;
      p.Rlift += 0.06 * on;
      p.gazeX += 0.4 * away * span(t, 0, 0.05, 0.35, 0.45);
      p.gazeY -= 0.4 * span(t, 0, 0.05, 0.35, 0.45);
    },
  },
};

/** How he gets into a feeling: what comes before he stands in it. */
export const takes = {
  curious: [1.1, (t, p) => {
    p.squash -= 0.045 * bell(t - 0.1, 0.09);
    p.headUp += 0.06 * bell(t - 0.34, 0.15);
    p.eyeH += 0.14 * bell(t - 0.3, 0.2);
    p.roll *= there(t, 0.06, 0.36);
  }],
  surprised: [1.2, (t, p, me) => {
    p.squash += -0.07 * bell(t - 0.08, 0.09) + 0.05 * bell(t - 0.38, 0.16);
    p.leanZ -= 0.07 * bell(t - 0.36, 0.2);
    p.headUp += 0.02 * bell(t - 0.36, 0.18);
    me.at(0.09, () => me.hop(1.75));
  }],
  happy: [1.2, (t, p, me) => {
    p.squash -= 0.12 * bell(t - 0.12, 0.09);
    p.nod -= 0.07 * bell(t - 0.12, 0.1);
    me.at(0.16, () => me.hop(2.15));
  }],
  proud: [1.6, (t, p) => {
    p.squash -= 0.06 * bell(t - 0.14, 0.11);
    p.nod -= 0.12 * bell(t - 0.16, 0.13);
    p.chest += 0.055 * bell(t - 0.72, 0.32);
    p.headUp += 0.02 * bell(t - 0.72, 0.32);
    p.open *= 1 - 0.9 * span(t, 0.22, 0.36, 0.7, 0.95);
  }],
  shy: [1.5, (t, p) => {
    p.squash -= 0.045 * bell(t - 0.2, 0.14);
    p.open *= 1 - 0.95 * bell(t - 0.18, 0.09);
    p.gazeX -= 0.4 * span(t, 0.1, 0.18, 0.9, 1.05);
    p.gazeY -= 0.6 * span(t, 0.1, 0.18, 0.9, 1.05);
  }],
  unsure: [1.2, (t, p) => {
    // By the outside, and it takes its time.
    hold(p, "R", OUT, 1 - there(t, 0.25, 0.75));
    p.headZ -= 0.06 * bell(t - 0.18, 0.13);
    p.squash -= 0.03 * bell(t - 0.18, 0.13);
    p.gazeX -= 0.7 * span(t, 0.14, 0.22, 0.66, 0.74);
    p.yaw -= 0.14 * span(t, 0.16, 0.4, 0.66, 0.95);
  }],
  angry: [1.3, (t, p, me) => {
    // He draws himself up, and then comes down on it.
    const up = bell(t - 0.2, 0.13);
    p.squash += 0.13 * up;
    p.chest += 0.05 * up;
    p.leanZ -= 0.17 * up;
    p.nod += 0.12 * up;
    p.squash -= 0.08 * bell(t - 0.46, 0.08);
    me.at(0.42, () => me.thud(0.6));
  }],
  sad: [2.4, (t, p) => {
    const breath = bell(t - 0.42, 0.26);
    p.chest += 0.05 * breath;
    p.squash += 0.06 * breath;
    p.nod += 0.24 * bell(t - 0.38, 0.27);
    p.Llift += 0.05 * breath;
    p.Rlift += 0.05 * breath;
    p.squash -= 0.025 * bell(t - 1.35, 0.32);
  }],
};

/** Two numbers from 0 to 1 that belong to the last thing `again` was asked for. */
const own = [0, 0];
const thrown = (n, kind) => {
  const x = Math.sin(n * 127.1 + kind * 311.7) * 43758.5453;
  return x - Math.floor(x);
};
/** Something that comes back now and then, never after the same time and never quite the same: how long ago it began. */
const again = (t, every, kind) => {
  const n = Math.floor(t / every) + 1;
  own[0] = thrown(n, kind + 0.31);
  own[1] = thrown(n, kind + 0.73);
  return t - (n - 1) * every - 0.4 * every * thrown(n, kind);
};
/**
 * What keeps on moving while he stands in a feeling: a movement that never beats time, and now and then something small that
 * only he who feels like that would do. (t, pose, bounce, seed, alone): two with another seed are never in step, and while he is
 * doing something else (not alone) there is no room for such small things.
 */
export const alive = {
  // He sways because he is glad, now a little more and now a little less, and at times it bubbles up in him.
  happy: (t, p, bounce = 1, seed = 0, alone = true) => {
    const b = t * TAU * 0.64 + 0.8 * drift(t * 0.6, seed);
    const s = Math.sin(b);
    const k = mix(0.6, 1, bounce) * (1 + 0.35 * drift(t * 0.45, seed + 3));
    p.squash += (0.012 * Math.cos(2 * b - 0.5) - 0.006) * k;
    p.x += 0.03 * k * s;
    p.leanX += 0.05 * k * s;
    p.roll -= 0.085 * k * Math.sin(b - 0.7);
    p.twist += 0.045 * k * Math.sin(b - 0.4);
    p.Ly += 0.12 * k * s;
    p.Ry -= 0.12 * k * s;
    p.Lay += 0.24 * k * s;
    p.Ray -= 0.24 * k * s;
    const u = !alone ? -1 : again(t - 1.4, 5.4, seed + 1);
    if (u < 0 || u > 1.7) return;
    const w = own[0] < 0.5 ? -1 : 1;
    const on = span(u, 0, 0.18, 0.7, 1.4);
    p.squash += 0.075 * Math.sin(u * TAU * 3.1) * Math.exp(-u * 2.1) * there(u, 0, 0.1);
    p.Llift += 0.07 * on;
    p.Rlift += 0.07 * on;
    p.roll += w * 0.1 * on;
    p.nod += 0.06 * on;
  },
  // He looks over all of you, with a small satisfied nod.
  proud: (t, p, _, seed = 0, alone = true) => {
    p.yaw += 0.1 * drift(t * 0.8, seed);
    p.leanX += 0.022 * drift(t * 0.9, seed + 2);
    const u = !alone ? -1 : again(t - 1.6, 6.2, seed + 2);
    if (u < 0 || u > 3) return;
    const w = own[0] < 0.5 ? -1 : 1;
    p.yaw += w * 0.3 * span(u, 0, 0.5, 1.1, 1.7);
    p.twist += w * 0.08 * span(u, 0.08, 0.6, 1.1, 1.8);
    p.chest += 0.03 * span(u, 1.2, 1.9, 2.1, 2.9);
    p.nod += 0.08 * bell(u - 1.9, 0.18) - 0.13 * bell(u - 2.2, 0.17);
    p.open *= 1 - 0.8 * span(u, 1.75, 1.95, 2.3, 2.5);
  },
  // He turns to and fro over his folded hands, and now and then he dares to look.
  shy: (t, p, _, seed = 0, alone = true) => {
    const w = Math.sin(t * 2.1 + 0.8 * drift(t * 0.7, seed));
    p.twist += 0.07 * Math.sin(t * 1.25 + drift(t * 0.5, seed + 1));
    p.leanX += 0.025 * Math.sin(t * 1.25 - 0.5 + drift(t * 0.5, seed + 1));
    p.Lx += 0.03 * w;
    p.Rx += 0.03 * Math.sin(t * 2.1 + 1);
    p.Ly += 0.02 * w;
    const u = !alone ? -1 : again(t - 1.6, 4.6, seed + 3);
    if (u < 0 || u > 2.2) return;
    const looks = span(u, 0, 0.08, 1.0 + 0.4 * own[0], 1.08 + 0.4 * own[0]);
    const away = span(u, 1.1 + 0.4 * own[0], 1.2 + 0.4 * own[0], 1.8, 2.1);
    p.nod += 0.09 * span(u, 0.05, 0.4, 1.0 + 0.4 * own[0], 1.4 + 0.4 * own[0]);
    p.gazeX = mix(p.gazeX, -0.4, looks) - 0.35 * away;
    p.gazeY += 0.12 * looks - 0.55 * away;
    p.eyeH += 0.07 * looks;
    p.upper += 0.14 * away;
    p.squash -= 0.014 * away;
  },
  // From one side to the other; he looks here, and there, and scratches the back of his head.
  unsure: (t, p, _, seed = 0, alone = true) => {
    const w = Math.sin(t * 1.15 + 0.7 * drift(t * 0.6, seed));
    p.leanX += 0.04 * w;
    p.x += 0.02 * w;
    p.roll += 0.045 * Math.sin(t * 1.15 - 0.7 + 0.7 * drift(t * 0.6, seed));
    const u = !alone ? -1 : again(t - 1.2, 4.4, seed + 4);
    if (u < 0 || u > 2.6) return;
    const over = span(u, 0, 0.07, 1.0, 1.07);
    p.gazeX -= 0.75 * over;
    p.yaw -= 0.22 * span(u, 0.06, 0.4, 1.05, 1.5);
    const rubs = Math.sin((u - 1.3) * TAU * 2) * span(u, 1.3, 1.5, 2.0, 2.4);
    p.Ry += 0.055 * rubs;
    p.Rax += 0.12 * rubs;
    p.roll += 0.02 * rubs;
  },
  // It keeps on shaking in him. At times he has to look away from it, and puffs.
  angry: (t, p, _, seed = 0, alone = true) => {
    p.x += 0.005 * Math.sin(t * 43) + 0.004 * Math.sin(t * 33 + 1);
    p.Ly += 0.02 * Math.sin(t * 37);
    p.Ry += 0.02 * Math.sin(t * 41 + 2);
    p.yaw += 0.05 * drift(t * 1.6, seed);
    p.leanX += 0.02 * drift(t * 1.1, seed + 1);
    const u = !alone ? -1 : again(t - 1.5, 4.8, seed + 5);
    if (u < 0 || u > 2.4) return;
    const w = own[0] < 0.5 ? -1 : 1;
    const off = span(u, 0, 0.2, 1.0, 1.35);
    p.yaw += w * 0.42 * off;
    p.nod += 0.13 * off;
    p.open *= 1 - 0.9 * span(u, 0.02, 0.14, 0.95, 1.1);
    p.squash += 0.05 * span(u, 0, 0.18, 0.3, 0.55) - 0.045 * bell(u - 0.72, 0.13);
    p.Llift += 0.09 * span(u, 0, 0.18, 0.32, 0.6);
    p.Rlift += 0.09 * span(u, 0, 0.18, 0.32, 0.6);
  },
  // It weighs on him. He sighs, looks up to see whether you are still there, and down again.
  sad: (t, p, _, seed = 0, alone = true) => {
    p.leanX += 0.03 * drift(t * 0.7, seed);
    p.roll += 0.04 * drift(t * 0.55, seed + 1);
    const u = !alone ? -1 : again(t - 2.2, 6.6, seed + 6);
    if (u < 0 || u > 3.8) return;
    if (own[0] < 0.55) {
      const fill = span(u, 0, 0.8, 0.9, 1.5);
      const out = span(u, 0.95, 1.6, 2.2, 3.6);
      p.chest += 0.05 * fill;
      p.squash += 0.035 * fill - 0.03 * out;
      p.nod += 0.1 * fill - 0.07 * out;
      p.Llift += 0.06 * fill - 0.02 * out;
      p.Rlift += 0.06 * fill - 0.02 * out;
      p.open *= 1 - 0.7 * span(u, 0.9, 1.2, 1.9, 2.4);
    } else {
      const looks = span(u, 0.1, 0.24, 1.9, 2.1);
      p.nod += 0.2 * span(u, 0.1, 0.7, 1.95, 2.8);
      p.gazeY += 0.4 * looks;
      p.upper -= 0.12 * looks;
      p.eyeH += 0.08 * looks;
    }
  },
  // The first fright goes out of him; his hands stay up a little longer than that.
  surprised: (t, p, _, seed = 0, alone = true) => {
    const r = Math.exp(-t * 0.7);
    p.eyeH -= 0.2 * (1 - r);
    p.Ly += 0.03 * Math.sin(t * 6) * r - 0.16 * (1 - r);
    p.Ry += 0.03 * Math.sin(t * 6 + 1) * r - 0.2 * (1 - r);
    p.leanX += 0.03 * drift(t * 0.9, seed) * (1 - r);
    const u = !alone ? -1 : again(t - 1.7, 4.2, seed + 7);
    if (u < 0 || u > 2.2) return;
    const w = own[0] < 0.5 ? -1 : 1;
    p.gazeX += w * 0.3 * span(u, 0, 0.06, 0.9, 0.97);
    p.yaw += w * 0.2 * span(u, 0.03, 0.3, 0.95, 1.4);
    p.eyeH += 0.1 * span(u, 0, 0.12, 0.8, 1.4);
  },
  // He has to see it from the other side as well.
  curious: (t, p, _, seed = 0, alone = true) => {
    p.leanX += 0.028 * drift(t * 0.9, seed);
    p.nod += 0.04 * drift(t * 1.2, seed + 1);
    const u = !alone ? -1 : again(t - 1.4, 5.2, seed + 8);
    if (u < 0 || u > 3.1) return;
    const over = span(u, 0, 0.42, 1.7 + 0.5 * own[0], 2.4 + 0.5 * own[0]);
    p.roll -= 0.4 * over;
    p.leanX -= 0.1 * over;
    p.x -= 0.05 * over;
    p.headUp += 0.03 * bell(u - 0.24, 0.16);
    p.leanZ += 0.03 * over;
    p.eyeH += 0.07 * over;
  },
};
export { span, bell, there };
