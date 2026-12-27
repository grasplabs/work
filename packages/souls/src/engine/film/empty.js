// Where there is nothing to show stands one of them, and his own body says why. Seven plays of a few seconds each. After it he
// rests, and now and then does something small, less and less often: somebody is reading there.
import { bell, span } from "./acts.js";
import { along, between, hex, toLab, toLight } from "./colour.js";
import { clamp, ease, mix, smooth } from "./math.js";
import { flatHands, hold } from "./poses.js";
import { addBuild, builds } from "./shapes.js";
import { createSoul } from "./soul.js";
import { rail, softly } from "./arrivals/lines.js";

const moved = (name, by) => {
  const h = { ...flatHands[name] };
  for (const k in by) h[k] += by[k];
  return h;
};
const as = (name, by) => ({ ...flatHands[name], ...by });
const SIDES = ["L", "R"];
/** Eyes that smile, `on` so much, and look at you again as far as `here` says. */
function glad(p, on, here = on) {
  p.open = mix(p.open, 0.34, on);
  p.bend = mix(p.bend, 1.4, on);
  p.eyeW += 0.18 * on;
  p.cheek = mix(p.cheek, 0.9, on);
  p.slant *= 1 - here;
  p.gazeX *= 1 - here;
  p.gazeY *= 1 - here;
}

// ------------------------------------------------------------ broken
// Here it is! And plop, her head is gone: it has sunk into her. She stands there with her arms out. She feels about where it
// ought to be, finds only the stem, and pulls herself up by that. As far as her eyes: she would rather not be seen just now.
const SHUT = 1.12; // so deep in her that only the stem looks out (`inside` in rig.js)
const EDGE = -0.42; // the edge lies right under her eyes
const SHY = -0.27; // and a little over them
const PLOP = 0.92;
const depth = rail([[0, 0], [PLOP - 0.1, 0], [PLOP + 0.14, 1], [2.72, 1], [2.98, 0.86], [3.2, 0.98], [3.42, 0.94], [3.72, 0.3], [4.5, 0.3], [5.1, 0.42]], 0.07);
const gives = as("show", { y: 1.62, ay: 0.4 });
/** A flat hand on top of her. */
const pats = as("eyes", { x: 0.56, y: 2.1, z: 0.42, ax: -0.8, ay: -0.1, az: 0.1, px: -0.2, py: -1, pz: -0.2, ex: 1, ey: 0.1, ez: 0.1, reach: 1.45, head: 0 });
const above = { ...pats, y: 2.42, ay: 0.12 };
const stem = as("eyes", { x: 0.2, y: 2.5, z: 0.2, ax: -0.75, ay: 0.5, az: 0.1, px: -0.4, py: -0.4, pz: -0.8, ex: 1, ey: 0, ez: 0.1, reach: 1.7, open: 0.2, curl: 1, head: 0 });
/** Her hands on the edge on either side of her eyes, as on a blanket. */
const blanket = as("eyes", { x: 0.96, y: 1.8, z: 0.48, ax: -0.6, ay: 0.36, az: 0.3, px: -0.3, py: -0.8, pz: -0.5, ex: 1, ey: -0.8, ez: 0.1, curl: 0.35, reach: 1.05, head: 0 });
const hello = as("wave", { x: 1.34, y: 1.86 });

const FEELS = [[1.66, "L"], [1.98, "R"], [2.2, "L"], [2.4, "R"]]; // where is it?
const felt = (x) => (me) => me.ripple(0.4, [x, 1.55, 0.3], 3, 0.3);
const top = [0, 1.5, 0.2];
const broken = {
  who: "peach",
  still: 5.3,
  view: ({ top: high, side }) => ({ high: high + 0.42, wide: 2 * side + 2.3, over: 1 }),
  // deeper: how much further in her head is than the story has it. crown: how much longer the stem.
  says: { deeper: 0, crown: 0 },
  story: {
    long: 5.4,
    cues: [
      [PLOP + 0.04, (me) => {
        me.body.push("squash", -1.5);
        me.loose.push("bellyY", -1.1);
        me.ripple(1.3, top, 3.4, 0.36);
      }],
      [1.94, felt(-0.3)], [2.26, felt(0.3)],
      [3.66, (me) => { me.body.push("squash", 0.6); me.ripple(0.8, top, 3.4, 0.36); }],
      [4.7, (me) => me.blink()],
    ],
    run(t, p, me, c) {
      c.deeper += depth(t);
      // Look, here it is!
      const proud = 1 - ease((t - 0.5) / 0.2);
      p.chest += 0.05 * proud;
      p.leanZ -= 0.05 * proud;
      p.nod += 0.12 * proud;
      // Something is wrong with her head. She looks up at it.
      const odd = span(t, 0.52, 0.62, PLOP - 0.02, PLOP + 0.08);
      p.eyeH += 0.45 * odd;
      p.eyeW += 0.18 * odd;
      p.gazeY += 0.9 * odd;
      p.roll += 0.09 * Math.sin(t * 52) * span(t, 0.56, 0.7, PLOP - 0.04, PLOP + 0.02);
      p.headUp += 0.09 * span(t, PLOP - 0.24, PLOP - 0.08, PLOP - 0.06, PLOP);
      p.squash += 0.035 * odd - 0.05 * bell(t - PLOP - 0.12, 0.09);

      // Her arms do not know it yet. Then one of them goes up to see, and the other.
      hold(p, "L", gives, 1 - ease((t - 1.62) / 0.34));
      hold(p, "R", gives, 1 - ease((t - 1.9) / 0.34));
      hold(p, "L", above, span(t, 1.6, 1.86, 4, 4.1));
      hold(p, "R", above, span(t, 1.88, 2.12, 2.5, 2.74));
      for (let i = 0; i < FEELS.length; i++) {
        const v = t - FEELS[i][0];
        hold(p, FEELS[i][1], pats, span(v, 0.12, 0.26, 0.3, 0.44));
        p.squash -= 0.022 * bell(v - 0.28, 0.06);
      }
      p.tilt += 0.05 * (span(t, 1.8, 2, 2.05, 2.2) - span(t, 2.1, 2.3, 2.36, 2.56));

      // The stem! Once, and once more with everything she has.
      hold(p, "R", stem, span(t, 2.5, 2.76, 4.2, 4.3));
      const one = span(t, 2.78, 2.96, 3.02, 3.16);
      const two = span(t, 3.18, 3.4, 3.56, 3.68);
      p.Ry += 0.12 * one + 0.2 * two;
      p.squash += 0.05 * one + 0.09 * two - 0.05 * span(t, 3.08, 3.2, 3.22, 3.34) - 0.06 * bell(t - 3.8, 0.08);
      p.leanX += 0.05 * one + 0.07 * two;
      p.roll += 0.03 * Math.sin(t * 60) * two;
      c.crown += 0.16 * one + 0.32 * two - 0.2 * bell(t - 3.76, 0.07);

      // As far as her eyes. Is anybody looking? You are.
      hold(p, "L", blanket, ease((t - 3.58) / 0.36));
      hold(p, "R", blanket, ease((t - 3.76) / 0.4));
      p.open *= 1 - 0.97 * span(t, PLOP, PLOP + 0.1, 3.84, 3.96);
      p.gazeX += -0.95 * span(t, 3.96, 4.04, 4.18, 4.26) + 0.9 * span(t, 4.2, 4.28, 4.42, 4.5) + 0.75 * span(t, 4.94, 5.02, 5.2, 5.4);
      p.yaw += -0.14 * span(t, 3.98, 4.14, 4.2, 4.36) + 0.14 * span(t, 4.24, 4.4, 4.44, 4.64);
      p.eyeH += 0.3 * span(t, 4.52, 4.6, 4.8, 4.94);
      p.gazeY += 0.25 * smooth(4.9, 5.2, t);
      const shame = smooth(4.8, 5.4, t);
      p.squash -= 0.035 * shame;
      p.slant -= 0.2 * shame;
      p.lower += 0.1 * shame;
      p.leanX -= 0.03 * shame;
      p.roll += 0.07 * shame;
    },
  },
  small: [
    // You are still there? Down she goes, waits, and comes up to see.
    {
      long: 2.3, cues: [[1.86, (me) => me.blink()]],
      run(u, p, me, c) {
        const down = span(u, 0.14, 0.3, 0.92, 1.5);
        p.eyeH += 0.25 * span(u, 0, 0.08, 0.14, 0.26);
        c.deeper += 0.62 * down;
        c.crown += -0.1 * bell(u - 0.3, 0.06) + 0.12 * Math.sin((u - 0.6) * 34) * span(u, 0.6, 0.7, 0.8, 0.9);
        p.open *= 1 - 0.9 * span(u, 0.2, 0.3, 1.02, 1.2);
        p.squash -= 0.03 * down;
        p.gazeX -= 0.8 * span(u, 1.24, 1.32, 1.5, 1.6);
      },
    },
    // To one side, to the other, and no.
    {
      long: 1.9, cues: [[1.16, (me) => me.blink()]],
      run(u, p) {
        p.gazeX += -1 * span(u, 0, 0.08, 0.42, 0.5) + 0.9 * span(u, 0.5, 0.58, 0.96, 1.04);
        p.yaw += -0.16 * span(u, 0.04, 0.22, 0.4, 0.58) + 0.15 * span(u, 0.52, 0.72, 0.94, 1.16);
      },
    },
    // She looks up at the stem: it is still on.
    {
      long: 2, cues: [[0.3, (me) => me.loose.push("flopX", 2.4)], [1.1, (me) => me.blink()]],
      run(u, p) {
        const up = span(u, 0, 0.1, 0.9, 1);
        p.gazeY += 0.95 * up;
        p.nod += 0.1 * up;
        p.eyeH += 0.12 * up;
      },
    },
  ],
  /** Clicked: out she comes, all of her head, waves, and remembers. */
  poke: {
    long: 2.9, cues: [[0.1, (me) => me.ripple(0.8, top, 3.4, 0.36)], [1.46, (me) => me.blink()]],
    run(u, p, me, c) {
      const out = span(u, 0.06, 0.2, 1.5, 2.3);
      c.deeper -= 0.42 * out;
      p.headUp += 0.07 * bell(u - 0.2, 0.08);
      p.squash += 0.06 * bell(u - 0.18, 0.09) - 0.05 * bell(u - 0.03, 0.05) + 0.03 * out;
      glad(p, span(u, 0.3, 0.42, 1.3, 1.44), out);
      const beat = Math.sin((u - 0.5) * 15) * span(u, 0.46, 0.6, 1.16, 1.3);
      hold(p, "L", hello, span(u, 0.16, 0.46, 1.3, 1.72));
      p.Lx += 0.14 * beat;
      p.Lax += 0.7 * beat;
      p.eyeH += 0.3 * span(u, 1.42, 1.5, 1.62, 1.8);
    },
  },
  /** It works again: and so does she. Here it is! */
  back: {
    long: 2.6, cues: [[0.1, (me) => me.ripple(1.3, top, 3.2, 0.5)], [0.3, (me) => me.hop(1.9)]],
    run(u, p, me, c) {
      const on = ease((u - 0.04) / 0.2);
      c.deeper -= 0.42 * on;
      p.headUp += 0.1 * bell(u - 0.24, 0.1);
      p.squash += 0.09 * bell(u - 0.2, 0.1) - 0.06 * bell(u - 0.04, 0.06) + 0.04 * on;
      glad(p, ease((u - 0.24) / 0.14), on);
      p.chest += 0.05 * on;
      p.light += 0.12 * on;
      for (const side of SIDES) hold(p, side, "rest", on);
      hold(p, "L", gives, span(u, 0.12, 0.44, 1.9, 2.5));
      hold(p, "R", gives, span(u, 0.18, 0.5, 1.96, 2.56));
    },
  },
  stands(p, me, c) {
    // 0: her head is where it belongs. 0.3: the edge under her eyes. 1: gone.
    const { rig } = me;
    const d = clamp(c.deeper, 0, 1.06);
    const edge = rig.inside(EDGE), shy = rig.inside(SHY);
    p.headUp += d < 0.3 ? (edge * d) / 0.3 : d < 0.42 ? mix(edge, shy, (d - 0.3) / 0.12) : mix(shy, rig.inside(SHUT), (d - 0.42) / 0.58);
    me.put({ crown: 1 + c.crown });
  },
};

// ------------------------------------------------------------ nothing
// There is a little light in the floor beside her. She pokes it. Nothing. Once more, and up comes a sprout: two leaves, and then two
// eyes. Look, look! she says. It looks where she is looking, sees you, and is gone, and there she stands and shows you nothing. It is
// shy, and it still has to grow. Soon.
const POKES = [0.62, 1.2];
const UP = 1.62;
const SHOWN = 2.5; // look!
const SEEN = 2.86; // it has seen you
const GONE = 3.2;
const AWAY = 0.27; // she is the larger of the two, so she stands nearer to the middle
/** The sprout: a child of hers, all gold. Two leaves on a stem, and large eyes. */
const gold = ["#ffe9a0", "#ffd36e", "#ffa24c", "#ff8f5a", "#ffc458", "#ffb45c"];
addBuild("sprout", {
  ...builds.bud,
  name: "Sprout",
  size: 0.46,
  hover: 0,
  crown: [
    { at: [0, 0.92, 0], to: [0.08, 1, 0], long: 0.62, wide: 0.085, bend: [-0.1, 0, 0], light: "#e4f58a", loose: 0.8 },
    { kind: "leaf", on: 0, at: [0, 1, 0], to: [-0.86, 0.66, 0.05], long: 0.72, wide: 0.2, flat: 0.45, bend: [-0.1, -0.2, 0], light: "#f2ff9c" },
    { kind: "leaf", on: 0, at: [0, 1, 0], to: [0.84, 0.74, 0.05], long: 0.62, wide: 0.18, flat: 0.45, bend: [0.1, -0.2, 0], light: "#f2ff9c" },
  ],
  eyes: { size: 1.5, apart: 0.5, y: -0.04 },
  lights: builds.bud.lights.map((l, i) => [...l.slice(0, 5), gold[i]]),
  headLights: builds.bud.headLights.map((l, i) => [...l.slice(0, 5), ["#ffd06a", "#ffbc58", "#fff0a8", "#ffa45e", "#ff8a5c"][i]]),
});
/** How deep in the floor it stands. -1.5: only its light. -1: the floor has a small warm hill over it. 0: its leaves. 1: they stand on their stem. 2: its eyes too. 3: all of it. */
const grown = rail([[-1.5, 2.36], [-1, 1.95], [0, 2.66], [1, 2.2], [2, 1.5], [3, 0]], 0.2);
/** From 0 to 1 as something springy goes: `quick` swings a second; with `calm` at 1 it never swings past. */
const sprung = (t, quick, calm) => {
  if (t <= 0) return 0;
  const w = 6.2832 * quick, d = w * calm, f = w * Math.sqrt(1 - calm * calm);
  return 1 - Math.exp(-d * t) * (Math.cos(f * t) + (d / f) * Math.sin(f * t));
};
const finger = as("loose", { x: 1.56, y: 0.74, z: 0.66, ax: 0.8, ay: -0.6, az: 0.2, px: -0.2, py: -0.8, pz: 0.3, ex: 0.6, ey: 0.8, ez: -0.4, open: 0.35, curl: 0.35, reach: 1.7 });
const pokes = { ...finger, x: 1.72, y: 0.36 };
/** Her hand lies on the floor before it: this is mine, and it is asleep. */
const guards = as("loose", { x: 1.56, y: 0.42, z: 0.78, ax: 0.8, ay: -0.4, az: 0.34, px: 0, py: -1, pz: 0, ex: 0.6, ey: 0.8, ez: -0.4, open: 0.9, curl: 0.12, reach: 1.5 });
const lap = as("loose", { x: 0.62, y: 0.86, z: 0.92, ax: 0.5, ay: -0.5, az: 0.4, px: -0.1, py: -0.7, pz: -0.6, open: 0.7, curl: 0.3 });
/** Look! With an open hand. */
const look = as("show", { x: 1.5, y: 1.5, z: 0.34, ax: 0.96, ay: 0.06, az: 0.16, px: -0.1, py: 0.9, pz: 0.42, ex: 0.3, ey: -1, ez: 0, reach: 1.6 });
const oh = { L: moved("flap", { x: -0.3, y: 0.42, ay: 0.8 }), R: moved("flap", { x: -0.34, y: 0.3, ay: 0.7 }) };
const nothing = {
  who: "bud",
  other: "sprout",
  still: 2.9,
  view: ({ top: high, side }) => ({ high: high + 0.2, wide: 2 * side + 3, over: 0.75 }),
  /** It lies where her finger ends, however long her arm is, and never under her. */
  ready(c) {
    const { size = 1, arms } = c.soul.rig.form.build;
    c.apart = Math.max(c.side + 0.42, c.soul.out.hands[1].wrist[0] - c.soul.stance.at[0] + 0.36 * size * (arms.hand ?? 1) + 0.1);
  },
  // up: how far the sprout is out. bows: how far she bends over it. sees: how much she looks at it, and not at you.
  says: { up: 0, bows: 0, sees: 0, warm: 0, shy: 0, pops: 0 },
  story: {
    long: 5.9,
    cues: [
      [POKES[0] + 0.02, (me, c) => c.them.splash(0.3)],
      [POKES[1] + 0.02, (me, c) => c.them.splash(0.42)],
      [UP + 0.03, (me, c) => { c.them.splash(0.8); me.loose.push("flopX", -3); }],
      [GONE, (me, c) => { c.them.splash(0.7); me.loose.push("flopX", 2); }],
      [3.78, (me) => me.blink()],
    ],
    run(t, p, me, c) {
      // ---- the sprout
      c.up += -1 - 0.36 * bell(t - POKES[0] - 0.05, 0.07) - 0.5 * span(t, POKES[1] - 0.02, POKES[1] + 0.12, UP - 0.08, UP) + 2.1 * sprung(t - UP, 2.6, 0.5)
        + 0.94 * ease((t - 2.06) / 0.24)
        + 0.2 * span(t, SEEN - 0.04, SEEN + 0.06, SEEN + 0.1, SEEN + 0.3) - 2.9 * ease((t - SEEN - 0.1) / 0.22) + 1.1 * ease((t - 4.1) / 0.5);
      c.warm += span(t, UP, UP + 0.2, SEEN + 0.1, GONE + 0.1);
      c.shy += span(t, SEEN - 0.12, SEEN, 4, 4.1);
      c.pops += bell(t - UP - 0.1, 0.08) - 0.7 * bell(t - UP - 0.3, 0.09) + 0.8 * bell(t - 2.2, 0.08) - 0.5 * bell(t - 2.36, 0.08) - 0.6 * bell(t - SEEN - 0.12, 0.08);
      // ---- she, bent over it: is there anybody in there?
      const near = span(t, -1, -0.5, UP - 0.02, UP + 0.12);
      c.bows += near + 0.22 * span(t, 0.8, 1, 1.08, 1.2) - 0.2 * bell(t - UP - 0.17, 0.12) + 0.5 * span(t, 1.9, 2.2, 2.44, 2.7) + 0.7 * span(t, 3.3, 3.56, 3.74, 4)
        + 0.5 * ease((t - 3.9) / 0.6);
      c.sees += 1 - ease((t - SHOWN) / 0.1) + span(t, 3.32, 3.4, 3.76, 3.86) + 0.9 * span(t, 4.24, 4.32, 4.72, 4.82);
      p.roll += 0.14 * span(t, 0.78, 0.98, 1.08, 1.22);
      const wow = span(t, UP + 0.05, UP + 0.12, 1.86, 1.96);
      const what = span(t, 3.24, 3.32, 3.66, 3.76); // where is it?
      p.eyeH += 0.4 * wow + 0.34 * what;
      p.eyeW += 0.14 * wow + 0.08 * what;
      p.squash += 0.08 * bell(t - UP - 0.17, 0.1);
      // So glad, of it and to show it to you; they sway to the same tune.
      const joy = span(t, 1.9, 2.02, 3.2, 3.28);
      glad(p, joy, ease((t - SHOWN) / 0.1));
      p.roll += 0.14 * Math.sin((t - 1.96) * 7) * span(t, 1.94, 2.1, 2.4, 2.6);
      p.chest += 0.05 * span(t, SHOWN, SHOWN + 0.24, 3.24, 3.4);
      // Oh. Well. Soon: she nods, and shuts her eyes for it.
      glad(p, span(t, 4.94, 5.06, 5.44, 5.62));
      p.nod -= 0.18 * span(t, 4.96, 5.1, 5.14, 5.28) + 0.14 * span(t, 5.3, 5.42, 5.46, 5.68);

      hold(p, "L", lap);
      hold(p, "R", finger, 1 - ease((t - UP) / 0.34));
      for (const when of POKES) hold(p, "R", pokes, span(t, when - 0.14, when, when + 0.04, when + 0.2));
      hold(p, "L", oh.L, span(t, UP + 0.02, UP + 0.36, 2.2, 2.4));
      hold(p, "R", oh.R, span(t, UP - 0.02, UP + 0.32, 2.16, 2.36));
      hold(p, "L", "clasp", span(t, 1.94, 2.3, 3.86, 4.26));
      hold(p, "R", "clasp", span(t, 1.9, 2.26, SHOWN + 0.2, SHOWN + 0.4));
      hold(p, "R", look, span(t, SHOWN - 0.08, SHOWN + 0.26, 4, 4.3));
      hold(p, "R", guards, ease((t - 3.86) / 0.44));
      // Pat, pat: sleep well.
      p.Ry += 0.22 * (bell(t - 4.44, 0.07) + bell(t - 4.68, 0.07));
    },
  },
  small: [
    // Is it asleep? It is.
    {
      long: 2.4, cues: [[0.8, (me, c) => c.them.loose.push("flopZ", 1.6)], [1.7, (me) => me.blink()]],
      run(u, p, me, c) {
        c.sees += span(u, 0, 0.1, 1.36, 1.46);
        c.bows += 0.3 * span(u, 0, 0.4, 1.3, 1.9);
        c.up += 0.4 * span(u, 0.6, 0.8, 0.96, 1.4);
        glad(p, span(u, 0.9, 1, 1.3, 1.4), 0);
      },
    },
    // It has a look at who is there, and goes in again.
    {
      long: 2.6, cues: [[1, (me, c) => c.them.blink()], [1.62, (me, c) => c.them.splash(0.4)]],
      run(u, p, me, c) {
        c.up += 1.9 * span(u, 0.1, 0.5, 1.46, 1.62);
        c.sees += span(u, 0.36, 0.44, 1.9, 2);
        p.eyeH += 0.24 * span(u, 0.4, 0.48, 0.8, 0.96);
        glad(p, span(u, 0.86, 0.96, 1.5, 1.6), 0);
      },
    },
  ],
  /** Clicked: she pokes it, and there it is again. */
  poke: {
    long: 3, cues: [[0.2, (me, c) => c.them.splash(0.3)], [0.4, (me, c) => c.them.splash(0.7)], [1.1, (me, c) => c.them.blink()], [2.1, (me, c) => c.them.splash(0.5)]],
    run(u, p, me, c) {
      c.up += 2 * sprung(u - 0.36, 2.3, 0.55) * (1 - ease((u - 1.94) / 0.22));
      c.sees += span(u, 0, 0.08, 1.1, 1.2) + 0.9 * span(u, 1.96, 2.04, 2.4, 2.5);
      c.bows += 0.3 * span(u, 0, 0.2, 0.3, 0.5);
      hold(p, "R", pokes, span(u, 0.04, 0.18, 0.22, 0.36));
      glad(p, span(u, 0.6, 0.7, 1.9, 2), 0);
      p.roll += 0.1 * Math.sin((u - 0.6) * 7) * span(u, 0.6, 0.8, 1.7, 1.9);
      c.warm += span(u, 0.4, 0.6, 1.9, 2.1);
    },
  },
  /** Something is there now: it grows, and stays. */
  back: {
    long: 2.6, cues: [[0.06, (me, c) => c.them.splash(0.8)], [0.5, (me) => me.hop(1.8)], [0.62, (me, c) => c.them.hop(1.5)], [1.4, (me, c) => c.them.blink()]],
    run(u, p, me, c) {
      c.up += 3 * sprung(u - 0.04, 1.5, 0.6);
      c.sees += span(u, 0, 0.08, 0.8, 0.9);
      glad(p, ease((u - 0.24) / 0.14), ease((u - 0.8) / 0.1));
      c.warm += ease(u / 0.3);
      c.bows -= 0.4 * ease(u / 0.4);
      hold(p, "L", "up", span(u, 0.3, 0.86, 1.6, 2.4));
      hold(p, "R", "up", span(u, 0.36, 0.92, 1.66, 2.46));
    },
  },
  stands(p, me, c) {
    me.put({ x: AWAY - 0.5 * c.apart });
    p.squash -= 0.15 * c.bows;
    p.leanX += 0.26 * c.bows;
    p.turn += 0.3 * c.bows;
    p.roll -= 0.08 * c.bows;
    const sees = clamp(c.sees);
    p.nod -= 0.3 * sees;
    p.yaw += 0.42 * sees;
    p.gazeX += 0.7 * sees;
    p.gazeY -= 0.8 * sees;
    // Its light on her.
    const shines = clamp(c.warm);
    GOLD.a[0] = GOLD.b[0] = WARM[0] = AWAY + 0.5 * c.apart;
    GOLD.c[3] = 0.9 * shines;
    WARM[3] = 1.1 * shines;
    c.soul.stance.kin = shines > 0.01 ? BESIDE : NOBODY;
    c.soul.stance.hearth = shines > 0.01 ? WARM : null;
  },
  side(t, p, me, c) {
    const { size } = me.rig.form.build;
    const y = -grown(c.up);
    me.put({ x: AWAY + 0.5 * c.apart, y: size * y, sunk: clamp(-3 * y), crown: smooth(-1, 0.2, c.up) });
    p.squash += 0.12 * c.pops;
    // It sways as things on a stem do.
    p.roll += 0.16 * Math.sin((t - 1.96) * 7) * c.warm;
    p.tilt += 0.06 * Math.sin((t - 1.96) * 7 - 0.5) * c.warm;
    // While it is in the floor its light comes and goes, slowly: somebody sleeps there.
    const sleeps = 1 - smooth(-0.9, 0.2, c.up);
    p.aura += 0.3 * c.warm + sleeps * (0.7 + 0.35 * Math.sin(t * 5.2));
    p.light += sleeps * (0.1 + 0.07 * Math.sin(t * 5.2));
    // It wakes up looking at her. And then it sees you.
    p.open *= smooth(1.75, 1.95, c.up);
    p.gazeX -= 0.8 * (1 - c.shy);
    p.gazeY += 0.5 * (1 - c.shy);
    p.yaw -= 0.4 * (1 - c.shy);
    p.eyeH += 0.1 + 0.4 * c.shy;
    p.eyeW += 0.14 * c.shy;
  },
};
// How it shines on her: the sprout as one line from its foot up, its colour, and where its warmth comes from.
const GOLD = { a: [0, 0, 0, 0.16], b: [0, 0.5, 0, 0.16], c: [1, 0.7, 0.3, 0] };
const BESIDE = [GOLD], NOBODY = [];
const WARM = [0, 0.42, 0.36, 0];

// ------------------------------------------------------------ search
// Is it here? His head is down on his shoulders and he has a hand over his eyes. So he sends his head up, and up, and then a little
// further: a periscope. The rest of him stands there with folded hands and waits. Far to the left, all the way round to the right.
// There! No. Down again, and he shows you his hands: nothing.
const THERE = 3.94;
const neck = rail([[0, -1], [0.62, -1], [0.78, -1.08], [1.18, -0.12], [1.4, -0.16], [1.74, 0.5], [1.96, 0.46], [2.3, 1], [4.5, 1], [5, -0.1], [5.26, 0.03], [5.54, 0]], 0.12);
/** Over his eyes, and it goes along with his head for as far as it can. */
const visor = as("eyes", { x: 0.44, y: 2.45, z: 0.97, ax: -0.96, ay: 0.1, az: 0.08, px: 0, py: -0.9, pz: -0.3, ex: 1, ey: -0.04, ez: 0.16, open: 1, curl: 0.1, reach: 1.65 });
/** On his belly, as somebody has them who has nothing to do with it. */
const waits = { L: as("clasp", { x: 0.2, y: 0.8, z: 1.14, ey: -0.7 }), R: as("over", { x: 0.26, y: 0.86, z: 1.28, ey: -0.7 }) };
const search = {
  who: "drift",
  still: 6,
  view: ({ top: high, side }) => ({ high: high + 0.36, wide: 2 * side + 1.8, over: 1.5 }),
  // neck: -1 his eyes just over his shoulders, 0 as he always is, 1 as long as it gets. round: where he looks, from left to right.
  says: { neck: 0, round: 0, empty: 0 },
  story: {
    long: 6.3,
    cues: [
      [1.34, (me) => me.blink()],
      [THERE, (me) => me.ripple(0.7, [0, 0.4, 0.7], 3.4, 0.4)],
      [4.9, (me) => me.blink()],
      [6, (me) => me.blink()],
    ],
    run(t, p, me, c) {
      c.neck += neck(t);
      // Low over the edge first: here? there?
      const [here, there] = [span(t, -1, -0.5, 0.26, 0.5), span(t, 0.3, 0.54, 0.62, 0.86)];
      c.round += 0.3 * (there - here);
      p.gazeX += 0.55 * (span(t, 0.36, 0.44, 0.66, 0.74) - span(t, -1, -0.5, 0.28, 0.36));
      // And then from up there, all the way round, as slowly as such a thing turns.
      c.round += -0.86 * span(t, 2.3, 2.66, 2.86, 3.6) + 0.8 * span(t, 2.94, 3.78, 4.36, 4.8);
      const seeks = span(t, -1, -0.5, 4.6, 4.8);
      p.upper += 0.12 * seeks;
      p.lower += 0.1 * seeks;
      // There! Oh. No.
      const oh = span(t, THERE, THERE + 0.07, 4.28, 4.38);
      p.eyeH += 0.55 * oh;
      p.eyeW += 0.18 * oh;
      p.upper -= 0.12 * oh;
      p.lower -= 0.1 * oh;
      p.headUp += 0.05 * bell(t - THERE - 0.12, 0.08);
      p.leanX += 0.1 * oh;
      p.squash += 0.05 * bell(t - THERE - 0.12, 0.1) - 0.05 * bell(t - 0.8, 0.1) - 0.05 * bell(t - 5.06, 0.1);
      p.open *= 1 - 0.45 * span(t, 4.34, 4.46, 4.7, 4.86);
      c.empty += ease((t - 5) / 0.62);
      p.eyeH += 0.12 * span(t, 5.24, 5.34, 5.6, 5.8);

      hold(p, "L", waits.L, 1 - ease((t - 5) / 0.62));
      hold(p, "R", waits.R, span(t, 1.5, 2.3, 5, 5.62));
      hold(p, "R", visor, 1 - ease((t - 1.42) / 0.66));
      // They tap a little. It takes its time up there.
      const taps = span(t, 2.4, 2.5, 3.8, 3.9);
      p.Ry += 0.05 * Math.max(0, Math.sin((t - 2.4) * 13)) * taps;
    },
  },
  small: [
    // One more look, just to be sure.
    {
      long: 2.5, cues: [[2, (me) => me.blink()]],
      run(u, p, me, c) {
        const up = span(u, 0.06, 0.4, 1.4, 1.9);
        c.neck += up;
        c.round += -0.9 * span(u, 0.36, 0.56, 0.74, 0.96) + 0.9 * span(u, 0.76, 0.98, 1.3, 1.56);
        c.empty -= 0.6 * up;
        p.squash -= 0.04 * bell(u - 0.04, 0.08) + 0.04 * bell(u - 1.92, 0.1);
      },
    },
    // Not there, and not there either.
    {
      long: 2.1, cues: [[1.3, (me) => me.blink()]],
      run(u, p) {
        p.gazeX += -0.95 * span(u, 0, 0.08, 0.5, 0.58) + 0.9 * span(u, 0.58, 0.66, 1.1, 1.18);
        p.yaw += -0.18 * span(u, 0.04, 0.24, 0.46, 0.66) + 0.18 * span(u, 0.6, 0.82, 1.08, 1.32);
      },
    },
  ],
  /** Clicked: but he has found you. */
  poke: {
    long: 2.7, cues: [[0.06, (me) => me.ripple(0.9, [0, 0.6, 0.7], 3.4, 0.4)], [1.9, (me) => me.blink()]],
    run(u, p, me, c) {
      const up = span(u, 0, 0.2, 1.5, 2.1);
      c.neck += 0.9 * up;
      c.empty -= up;
      p.leanZ += 0.08 * up;
      p.eyeH += 0.34 * span(u, 0, 0.08, 0.36, 0.48);
      glad(p, span(u, 0.38, 0.5, 1.6, 1.74), up);
      const beat = Math.sin((u - 0.5) * 15) * span(u, 0.46, 0.6, 1.2, 1.4);
      hold(p, "R", hello, span(u, 0.14, 0.44, 1.36, 1.86));
      p.Rx += 0.14 * beat;
      p.Rax += 0.7 * beat;
    },
  },
  /** Found after all. */
  back: {
    long: 2.4, cues: [[0.04, (me) => me.ripple(1, [0, 0.5, 0.7], 3.4, 0.5)], [0.34, (me) => me.hop(1.8)]],
    run(u, p, me, c) {
      const on = ease(u / 0.24);
      c.empty -= ease((u - 0.06) / 0.6);
      c.neck += 0.8 * span(u, 0, 0.2, 0.9, 1.4);
      p.eyeH += 0.34 * span(u, 0, 0.08, 0.26, 0.36);
      glad(p, ease((u - 0.28) / 0.12), on);
      hold(p, "L", "up", span(u, 0.1, 0.7, 1.5, 2.36));
      hold(p, "R", "up", span(u, 0.06, 0.64, 1.56, 2.4));
    },
  },
  stands(p, me, c) {
    const down = me.rig.inside(-0.4); // how far his head can go down, with his eyes still over the edge
    p.headUp += c.neck < 0 ? -down * c.neck : -0.34 * down * c.neck;
    p.squash += 0.24 * Math.max(0, c.neck);
    p.wide -= 0.1 * Math.max(0, c.neck);
    const round = clamp(c.round, -1.1, 1.1);
    p.yaw += 1.05 * round;
    p.gazeX += 0.85 * round;
    p.turn += 0.16 * round;
    p.leanX += 0.05 * round;
    p.roll -= 0.05 * round;
    // Nothing.
    const none = clamp(c.empty);
    hold(p, "L", "shrug", none);
    hold(p, "R", "shrug", none);
    p.roll += 0.2 * none;
    p.nod -= 0.05 * none;
    p.slant -= 0.16 * none;
  },
};

// ------------------------------------------------------------ done
// That was the last of it, says his nod. A good long stretch, his hands behind his head, and then he goes down into the floor as the
// sun does in the evening, until there is only the best of him to be seen, and shines. One eye: are you still at it?
const stretch = { L: moved("up", { x: 0.12, y: 0.16 }), R: moved("up", { x: 0.02, y: 0.06 }) };
const behind = as("nape", { x: 0.84, y: 2.18, z: -0.14, ax: -0.76, ay: 0.4, az: -0.3, ey: 0.02, reach: 1.24 });
const sets = rail([[0, 0], [2.66, 0], [3.3, 0.36], [4.4, 1], [4.9, 1]], 0.3);
const done = {
  who: "sol",
  still: 5.2,
  view: ({ top: high, side }) => ({ high: high + 0.6, wide: 2 * side + 1.3, over: 1 }),
  // down: 0 he stands, 1 as deep as he likes it. shines: how much more than usual. rests: his hands are behind his head. asleep: his
  // eyes are shut. one: but for one of them.
  says: { down: 0, shines: 0, rests: 0, asleep: 0, one: 0 },
  story: {
    long: 6,
    cues: [
      [0.98, (me) => me.blink()],
      [2.9, (me) => me.splash(0.6)], [3.5, (me) => me.splash(0.5)], [4.16, (me) => me.splash(0.6)],
      [4.5, (me) => me.ripple(0.8, [0, 0.3, 0.8], 1.8, 0.6)],
    ],
    run(t, p, me, c) {
      // Everything is done: there, and there.
      hold(p, "L", "hips", 1 - ease((t - 1.06) / 0.5));
      hold(p, "R", "hips", 1 - ease((t - 1.14) / 0.5));
      p.gazeX += -0.8 * span(t, -1, -0.5, 0.2, 0.28) + 0.8 * span(t, 0.22, 0.3, 0.52, 0.6);
      p.yaw += -0.24 * span(t, -1, -0.5, 0.16, 0.42) + 0.24 * span(t, 0.2, 0.46, 0.5, 0.74);
      p.chest += 0.05 * span(t, -1, -0.5, 1, 1.3);
      glad(p, span(t, 0.56, 0.68, 0.9, 0.98), 0);
      p.nod += 0.1 * span(t, 0.44, 0.58, 0.6, 0.72) - 0.2 * span(t, 0.62, 0.76, 0.8, 1);
      // And now: a stretch, to the one side and to the other.
      const long = span(t, 1.3, 1.86, 2.1, 2.6);
      p.squash += 0.13 * long - 0.05 * bell(t - 1.26, 0.12);
      p.nod += 0.2 * long;
      p.leanX += 0.09 * span(t, 1.46, 1.76, 1.8, 2.06) - 0.09 * span(t, 1.82, 2.1, 2.16, 2.5);
      p.roll += -0.12 * span(t, 1.46, 1.76, 1.8, 2.06) + 0.12 * span(t, 1.82, 2.1, 2.16, 2.5);
      p.chest += 0.05 * long;
      c.shines += 0.5 * long;
      hold(p, "L", stretch.L, span(t, 1.1, 1.78, 2.06, 2.66));
      hold(p, "R", stretch.R, span(t, 1.18, 1.86, 2.14, 2.74));
      c.rests += ease((t - 2.1) / 0.66);
      c.down += sets(t);
      c.asleep += ease((t - 1.44) / 0.2) - span(t, 2.44, 2.56, 2.86, 3);
      c.shines += smooth(2.8, 4.6, t);
      // Aah.
      p.squash += 0.04 * span(t, 4.2, 4.5, 4.52, 4.86) - 0.02 * bell(t - 4.94, 0.12);
      // One eye.
      c.one += span(t, 4.96, 5.08, 5.52, 5.68);
    },
  },
  small: [
    // He breathes in, and it gets a little lighter all round him.
    {
      long: 3, cues: [[1.1, (me) => { me.splash(0.5); me.ripple(0.7, [0, 0.2, 0.8], 1.6, 0.6); }]],
      run(u, p, me, c) {
        const deep = span(u, 0.1, 1, 1.2, 2.4);
        c.down -= 0.1 * deep;
        p.squash += 0.03 * deep;
        c.shines += 0.5 * deep;
      },
    },
    // Is there anything? No. Good.
    {
      long: 1.9, cues: [],
      run(u, p, me, c) {
        c.one += span(u, 0.1, 0.22, 1.2, 1.36);
        p.gazeX -= 0.6 * span(u, 0.5, 0.58, 0.9, 0.98);
      },
    },
    // A little more to this side.
    {
      long: 2.4, cues: [[0.5, (me) => me.splash(0.3)]],
      run(u, p, me, c) {
        const over = span(u, 0.1, 0.6, 1.3, 2.1);
        p.leanX -= 0.07 * over;
        p.roll += 0.12 * over;
        c.down += 0.05 * over;
      },
    },
  ],
  /** Clicked: both eyes, and a wink. */
  poke: {
    long: 2.4, cues: [[0.1, (me) => me.splash(0.4)]],
    run(u, p, me, c) {
      const up = span(u, 0, 0.3, 1.5, 2.2);
      c.down -= 0.3 * up;
      c.asleep -= span(u, 0.02, 0.12, 1.36, 1.5);
      p.nod += 0.06 * up;
      p.winkR += span(u, 0.68, 0.78, 1.04, 1.16);
      p.cheek += 0.7 * span(u, 0.62, 0.74, 1.2, 1.4);
      p.lower += 0.24 * span(u, 0.62, 0.74, 1.2, 1.4);
      p.roll -= 0.1 * span(u, 0.62, 0.84, 1.1, 1.4);
    },
  },
  /** There is something to do again: up he comes, and is glad of that too. */
  back: {
    long: 2.4, cues: [[0.1, (me) => me.splash(0.7)], [0.66, (me) => me.hop(1.4)]],
    run(u, p, me, c) {
      c.down -= ease((u - 0.04) / 0.5);
      c.asleep -= ease(u / 0.14);
      c.rests -= ease((u - 0.1) / 0.5);
      c.shines -= 0.4 * ease(u / 0.6);
      p.squash += 0.08 * bell(u - 0.46, 0.14);
      glad(p, ease((u - 0.6) / 0.14));
      hold(p, "L", "hips", ease((u - 0.3) / 0.5));
      hold(p, "R", "hips", ease((u - 0.36) / 0.5));
    },
  },
  stands(p, me, c) {
    // His shoulders stay above the floor.
    const { size = 1, arms } = me.rig.form.build;
    const y = (0.26 - arms.shoulder[1] * size) * c.down;
    me.put({ y, sunk: smooth(0, 0.12, -y) });
    const rest = clamp(c.rests);
    hold(p, "L", behind, rest);
    hold(p, "R", behind, rest);
    p.nod += 0.14 * rest;
    p.leanZ -= 0.08 * rest;
    p.aura += 0.9 * c.shines;
    p.light += 0.1 * c.shines;
    const shut = clamp(c.asleep);
    p.open *= 1 - 0.95 * shut;
    p.bend -= 0.9 * shut;
    p.cheek = Math.max(p.cheek, 0.6 * shut);
    p.eyeW += 0.1 * shut;
    const one = clamp(c.one);
    p.open = mix(p.open, 0.86, one);
    p.bend *= 1 - one;
    p.winkL += one;
  },
};

// ------------------------------------------------------------ locked
// The doorman, with his arms folded. There is a light behind him, and that is what you came for: it looks out on one side, and he
// stands before it, and on the other, and he is there too. He is sorry, he says, and behind his back it shakes its head as he does.
// But somebody else can let you in, if you ask.
const folds = {
  L: as("clasp", { x: 0.05, y: 1.24, z: 1.16, ax: -1, ay: 0.1, az: 0, ey: -0.25, ez: 0.1 }),
  R: as("over", { x: 0.05, y: 1.32, z: 1.3, ax: -1, ay: 0.1, az: 0, ey: -0.25, ez: 0.1 }),
};
const stop = as("ready", { x: 1.2, y: 1.72, z: 1.1, ax: 0.04, ay: 1, az: 0.05, px: 0, py: 0, pz: 1, reach: 1.2 });
const aside = as("show", { x: 1.5, y: 1.3, z: 0.8, ax: 0.9, ay: 0.22, az: 0.3 });
// Where it stands behind him: -1 out on the left, 1 on the right; and where he stands himself.
const peeks = rail([[0, 0], [0.24, 0], [0.56, -1], [1.0, -1], [1.26, 0], [1.34, 0], [1.64, 1], [2.04, 1], [2.34, 0], [3.1, 0], [3.44, -0.86], [6, -0.86]], 0.1);
const guardsIt = rail([[0, 0], [0.92, 0], [1.24, -1], [1.72, -1], [2.14, 0.9], [2.5, 0.9], [2.92, 0], [6, 0]], 0.14);
const locked = {
  who: "reed",
  other: "sprout",
  still: 3.7,
  view: ({ top: high, side }) => ({ high: high + 0.12, wide: 2 * side + 3, over: 0.9 }),
  // out: how far it looks out from behind him, and on which side. stands: where he stands. talks: his right hand is not folded, it says
  // something. free: he has let it go.
  says: { out: 0, stands: 0, talks: 0, no: 0, bows: 0, free: 0 },
  story: {
    long: 6.2,
    cues: [
      [0.5, (me, c) => c.them.blink()],
      [1.56, (me, c) => c.them.hop(1.5)],
      [2.86, (me) => me.blink()],
      [4.5, (me, c) => c.them.blink()],
      [5.5, (me) => me.blink()],
    ],
    run(t, p, me, c) {
      c.out += peeks(t);
      c.stands += guardsIt(t);
      // What is that? And there?
      p.gazeX += -0.8 * span(t, 0.72, 0.8, 1.3, 1.38) + 0.8 * span(t, 1.76, 1.84, 2.4, 2.48);
      p.gazeY -= 0.8 * (span(t, 0.72, 0.8, 1.3, 1.38) + span(t, 1.76, 1.84, 2.4, 2.48));
      p.yaw += -0.3 * span(t, 0.76, 0.96, 1.3, 1.54) + 0.3 * span(t, 1.8, 2, 2.4, 2.66);
      p.nod -= 0.14 * (span(t, 0.76, 0.96, 1.3, 1.54) + span(t, 1.8, 2, 2.4, 2.66));
      p.eyeH += 0.24 * (span(t, 0.7, 0.78, 0.9, 1) + span(t, 1.74, 1.82, 1.94, 2.04));
      // No. He would like to, but no.
      const no = span(t, 3.02, 3.2, 4.1, 4.28);
      c.no += Math.sin((t - 3.02) * 8.4) * no;
      p.yaw += 0.42 * c.no;
      p.roll += 0.07 * Math.sin((t - 3.02) * 8.4 - 0.8) * no;
      p.lower += 0.2 * no;
      p.slant -= 0.2 * span(t, 2.9, 3.1, 4.9, 5.2);
      hold(p, "R", stop, span(t, 2.52, 3.08, 4.2, 4.62));
      // That way, please.
      const way = span(t, 4.26, 4.54, 5.1, 5.44);
      hold(p, "R", aside, span(t, 4.18, 4.66, 5.16, 5.7));
      p.gazeX += 0.8 * span(t, 4.32, 4.4, 4.74, 4.82);
      p.yaw += 0.3 * span(t, 4.34, 4.58, 4.72, 4.98);
      p.roll -= 0.12 * way;
      p.leanX += 0.05 * way;
      p.nod -= 0.14 * span(t, 4.88, 5.04, 5.08, 5.26);
      c.talks += span(t, 2.5, 3.04, 5.24, 5.84);
    },
  },
  small: [
    // Wait. He looks down there; it is gone. He looks at you, and there it is again.
    {
      long: 3.4, cues: [[1.7, (me) => me.blink()], [2.9, (me, c) => c.them.blink()]],
      run(u, p, me, c) {
        c.out += 0.86 * span(u, 0.4, 0.62, 2.1, 2.6);
        const sees = span(u, 0.2, 0.28, 1.16, 1.24);
        p.gazeX -= 0.8 * sees;
        p.gazeY -= 0.8 * sees;
        p.yaw -= 0.28 * span(u, 0.24, 0.48, 1.12, 1.4);
        p.nod -= 0.12 * span(u, 0.24, 0.48, 1.12, 1.4);
      },
    },
    // Nobody there? Nobody.
    {
      long: 2, cues: [[1.3, (me) => me.blink()]],
      run(u, p) {
        p.gazeX += -0.95 * span(u, 0, 0.08, 0.5, 0.58) + 0.9 * span(u, 0.58, 0.66, 1.1, 1.18);
        p.yaw += -0.3 * span(u, 0.04, 0.24, 0.46, 0.66) + 0.3 * span(u, 0.6, 0.82, 1.08, 1.32);
      },
    },
    // It tries the other side. He is there.
    {
      long: 3.6, cues: [[0.7, (me, c) => c.them.hop(1.4)], [2.4, (me) => me.blink()]],
      run(u, p, me, c) {
        c.out += 0.86 * span(u, 0, 0.3, 2.6, 3.1) + 0.95 * span(u, 0.42, 0.76, 1.5, 1.8);
        const sees = span(u, 0.9, 0.98, 1.8, 1.88);
        p.gazeX += 0.8 * sees;
        p.gazeY -= 0.8 * sees;
        p.yaw += 0.28 * span(u, 0.94, 1.16, 1.76, 2.04);
        p.nod -= 0.12 * span(u, 0.94, 1.16, 1.76, 2.04);
        c.stands += 0.9 * span(u, 1.2, 1.6, 1.86, 2.4);
      },
    },
  ],
  /** Clicked: a small bow. */
  poke: {
    long: 2.4, cues: [[1.7, (me) => me.blink()]],
    run(u, p, me, c) {
      const bow = span(u, 0.1, 0.5, 0.86, 1.4);
      p.leanZ += 0.16 * bow;
      p.nod -= 0.34 * bow;
      p.squash -= 0.05 * bow;
      glad(p, span(u, 0.2, 0.32, 1.2, 1.34), 0);
      c.talks += span(u, 0, 0.36, 1.3, 1.84);
      hold(p, "R", "heart", span(u, 0, 0.36, 1.24, 1.74));
      // And it bows as well.
      c.bows += span(u, 0.3, 0.66, 0.96, 1.4);
    },
  },
  /** You may: he steps aside, and there it comes. */
  back: {
    long: 3, cues: [[0.86, (me, c) => c.them.hop(2)], [1.5, (me, c) => c.them.hop(1.6)], [1.3, (me) => me.blink()]],
    run(u, p, me, c) {
      c.free += ease((u - 0.1) / 0.7);
      c.talks += ease(u / 0.44);
      hold(p, "R", aside, ease((u - 0.1) / 0.5));
      const bow = span(u, 0.3, 0.7, 1.2, 1.7);
      p.leanZ += 0.12 * bow;
      p.nod -= 0.26 * bow;
      glad(p, ease((u - 0.4) / 0.14), ease((u - 1) / 0.2));
      p.gazeX += 0.7 * span(u, 0.3, 0.4, 0.9, 1);
    },
  },
  stands(p, me, c) {
    const free = clamp(c.free);
    p.x += 0.34 * c.stands * (1 - free) - (0.5 * c.side + 0.34) * free;
    p.leanX += 0.08 * c.stands * (1 - free);
    // Whoever tries to look past him finds him there.
    p.x += 0.3 * c.sight * (1 - free);
    p.leanX += 0.07 * c.sight * (1 - free);
    hold(p, "L", folds.L);
    hold(p, "R", folds.R, 1 - clamp(c.talks));
  },
  side(t, p, me, c) {
    const free = clamp(c.free);
    const out = clamp(c.out, -1, 1) * (1 - free);
    // Behind him, wherever he is.
    const at = c.soul.stance.at[0];
    me.put({ x: mix(at * (1 - Math.abs(out)) + (c.side + 0.1) * out, 0.5 * c.side + 0.5, free), z: mix(-0.85, 0.1, free), size: 0.88 });
    p.leanX += 0.2 * out;
    p.roll -= 0.16 * out;
    p.aura += 0.5;
    glad(p, smooth(0.6, 1, free));
    p.eyeH += 0.2;
    p.yaw += 0.42 * c.no;
    p.nod -= 0.4 * c.bows;
    p.leanZ += 0.14 * c.bows;
  },
};

// ------------------------------------------------------------ offline
// He has gone cold: he is blue, and his flame is small. He rubs his hands, he blows on them, and there it is, in his belly: fire! It
// gets as far as his head. Then it goes out again. It will come, he holds himself and waits. And when it does come it runs out over
// all of him.
const COLD = ["#33209c", "#3e78f2", "#b4efff"].map((c) => toLab(hex(c)));
const toHex = (l) => "#" + toLight(l).map((v) => Math.round(255 * Math.min(1, v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055)).toString(16).padStart(2, "0")).join("");
/** The name of the same one gone cold: his darkest light is indigo now, his lightest is ice, whatever colours he has. */
function coldOf(name) {
  const key = `${name}, cold`;
  if (builds[key]) return key;
  const { lights, headLights, crown, two, ...rest } = builds[name];
  const how = [...lights, ...headLights].map((l) => toLab(hex(l[5]))[0]);
  const least = Math.min(...how), most = Math.max(...how, least + 0.05);
  const cools = (c) => {
    const l = toLab(hex(c));
    return toHex(between(l, along(COLD, clamp(0.4 + (1.4 * (l[0] - least)) / (most - least), 0, 1.999)), 0.95));
  };
  const all = (list) => list?.map((l) => [...l.slice(0, 5), cools(l[5])]);
  return addBuild(key, {
    ...rest, lights: all(lights), headLights: all(headLights), crown: crown?.map((c) => ({ ...c, light: c.light && cools(c.light) })),
    ...(two && { two: { ...two, lights: all(two.lights), headLights: all(two.headLights) } }),
  });
}
/** His arms round himself. */
const huddles = {
  L: as("clasp", { x: -0.42, y: 1.16, z: 0.98, ax: -0.8, ay: 0.5, az: -0.2, ey: -0.5, ez: 0.2, reach: 1.5 }),
  R: as("over", { x: -0.42, y: 1.1, z: 1.16, ax: -0.8, ay: 0.5, az: -0.2, ey: -0.5, ez: 0.2, reach: 1.5 }),
};
/** Whoever has an edge down his front has each hand on its own side of it: over that edge it would jump. */
const holds = { L: { ...huddles.L, x: 0.12, y: 1.2, z: 1.16 }, R: { ...huddles.R, x: 0.12, y: 1.06, z: 1.26 } };
const rubs = as("clasp", { x: 0.1, y: 1.16, z: 1.24, ax: -0.5, ay: 0.8, az: 0.2, px: -0.9, py: 0, pz: -0.3, ey: -0.6 });
const cupped = as("mouth", { x: 0.2, y: 1.62, z: 1.16, ax: -0.4, ay: 0.8, az: 0.2 });
const LOW = 0.6; // that much is left of his flame
const FALLS = 3.92; // it goes out
/** How far the fire has come: 0 there is none, 1 a spot in his belly, 2.4 his head, 4.4 the tip of his tail. */
const catches = rail([[0, 0], [2.5, 0], [2.96, 1.5], [3.22, 2.5], [3.36, 2.35], [3.52, 2.6], [3.7, 2.4], [FALLS, 2.5], [FALLS + 0.16, 1.5], [FALLS + 0.36, 0.6], [FALLS + 0.52, 0], [7, 0]], 0.08);
const flame = rail([[0, LOW], [2.72, LOW], [3.06, 1.3], [3.2, 1.12], [3.36, 1.22], [3.7, 1.04], [FALLS, 1.1], [FALLS + 0.2, 0.34], [FALLS + 0.68, LOW], [7, LOW]], 0.08);
const offline = {
  who: "flare",
  cold: true,
  ready(c) { c.edged = (c.soul.rig.form.build.body.facets ?? 2) < 1.7; },
  still: 0.7,
  view: ({ top: high, side }) => ({ high: high + 0.24, wide: 2 * side + 1.6, over: 0.85 }),
  // flame: how large it is. hope: how far the fire in him has come. huddled: his arms are round him. shivers. well: it is there again.
  says: { flame: 0, hope: 0, huddled: 0, shivers: 0, well: 0 },
  story: {
    long: FALLS + 2.08,
    cues: [
      [1.02, (me) => me.blink()],
      [3, (me) => me.ripple(0.9, [0, 1.4, 0.8], 3.2, 0.4)],
      [FALLS + 0.08, (me) => { me.body.push("squash", -0.7); me.loose.push("bellyY", -0.5); }],
      [FALLS + 0.68, (me) => me.blink()],
      [FALLS + 1.58, (me) => me.blink()],
    ],
    run(t, p, me, c) {
      const u = t - FALLS;
      c.flame += flame(t);
      c.hope += catches(t);
      // Brr. He looks up at what is left of it.
      c.huddled += 1 - ease((t - 0.96) / 0.34) + ease((u - 0.62) / 0.74);
      c.shivers += span(t, -1, -0.5, 0.3, 0.42) + span(t, 0.66, 0.74, 0.94, 1.04) + 0.8 * span(u, 1.24, 1.32, 1.58, 1.72);
      p.gazeY += 0.85 * span(t, 0.3, 0.38, 0.86, 0.94);
      p.nod += 0.12 * span(t, 0.32, 0.5, 0.84, 1.06);
      // He rubs his hands, faster and faster.
      const rub = span(t, 1.24, 1.44, 2.14, 2.26);
      const goes = 0.1 * Math.sin(24 * (t - 1.2) + 5 * (t - 1.2) ** 2) * rub;
      hold(p, "L", rubs, span(t, 0.98, 1.34, 2.12, 2.42));
      hold(p, "R", rubs, span(t, 0.98, 1.34, 2.12, 2.42));
      p.Ly += goes;
      p.Ry -= goes;
      p.roll += 0.25 * goes;
      p.nod -= 0.16 * rub;
      p.gazeY -= 0.7 * span(t, 1.12, 1.2, 2.86, 2.94);
      // In goes the air, and out.
      const deep = span(t, 2.12, 2.44, 2.5, 2.64), blow = span(t, 2.54, 2.66, 2.86, 3);
      hold(p, "L", cupped, span(t, 2.08, 2.42, 3.32, 3.4));
      hold(p, "R", cupped, span(t, 2.08, 2.42, 3.36, 3.44));
      p.chest += 0.07 * deep;
      p.squash += 0.05 * deep - 0.05 * blow;
      p.nod += 0.12 * deep - 0.2 * blow;
      p.leanZ += 0.05 * blow - 0.04 * deep;
      p.upper += 0.2 * blow;
      c.hope += 0.62 * rub * smooth(1.5, 2.1, t);
      // There! It burns!
      const hope = span(t, 2.98, 3.08, FALLS + 0.04, FALLS + 0.2);
      hold(p, "L", "ready", span(t, 2.92, 3.32, FALLS + 1.38, FALLS + 1.48));
      hold(p, "R", "ready", span(t, 2.96, 3.36, FALLS + 1.38, FALLS + 1.48));
      p.eyeH += 0.4 * hope;
      p.eyeW += 0.12 * hope;
      p.gazeY += 0.9 * span(t, 2.96, 3.04, 3.42, 3.5) + 0.9 * span(u, 0.04, 0.12, 0.48, 0.58);
      p.nod += 0.14 * span(t, 2.98, 3.2, FALLS + 0.44, FALLS + 0.68);
      glad(p, span(t, 3.4, 3.5, FALLS - 0.02, FALLS + 0.05));
      p.squash += 0.05 * hope - 0.05 * span(u, 0.04, 0.3, 0.78, 1.18);
      p.slant -= 0.3 * span(u, 0.1, 0.24, 0.98, 1.38);
      p.roll += 0.1 * ease((u - 0.78) / 0.6);
      p.slant -= 0.14 * ease((u - 0.78) / 0.6);
    },
  },
  small: [
    // Brr.
    {
      long: 1.8, cues: [[1.3, (me) => me.blink()]],
      run(u, p, me, c) {
        c.shivers += span(u, 0.06, 0.16, 0.9, 1.1);
        p.squash -= 0.03 * span(u, 0.04, 0.2, 0.9, 1.2);
        c.flame -= 0.1 * span(u, 0, 0.2, 0.8, 1.1);
      },
    },
    // Does it? He looks up. No, not yet.
    {
      long: 2.6, cues: [[2.1, (me) => me.blink()]],
      run(u, p, me, c) {
        c.flame += 0.5 * span(u, 0.1, 0.36, 0.7, 1) + 0.08 * Math.sin(u * 21) * span(u, 0.2, 0.4, 0.7, 1);
        const up = span(u, 0.3, 0.38, 1.6, 1.7);
        p.gazeY += 0.9 * up;
        p.nod += 0.14 * span(u, 0.32, 0.54, 1.56, 1.84);
        p.eyeH += 0.26 * span(u, 0.32, 0.42, 0.8, 1);
      },
    },
    // He warms his hands once more.
    {
      long: 2.4, cues: [],
      run(u, p, me, c) {
        const rub = span(u, 0.3, 0.5, 1.4, 1.6);
        c.huddled -= span(u, 0, 0.4, 1.5, 2.1);
        hold(p, "L", rubs, span(u, 0, 0.4, 1.5, 2.1));
        hold(p, "R", rubs, span(u, 0, 0.4, 1.5, 2.1));
        p.Ly += 0.1 * Math.sin(u * 27) * rub;
        p.Ry -= 0.1 * Math.sin(u * 27) * rub;
        p.gazeY -= 0.7 * span(u, 0.1, 0.18, 1.5, 1.6);
        p.nod -= 0.14 * span(u, 0.1, 0.36, 1.46, 1.8);
        c.hope += 0.62 * rub;
      },
    },
  ],
  /** Clicked: somebody is there, and that is warm too. */
  poke: {
    long: 2.7, cues: [[0.1, (me) => me.ripple(0.8, null, 2.6, 0.5)], [1.9, (me) => me.blink()]],
    run(u, p, me, c) {
      const warm = span(u, 0.04, 0.4, 1.5, 2.2);
      c.flame += 0.5 * warm;
      c.hope += 1.5 * warm;
      c.huddled -= span(u, 0, 0.5, 1.5, 2.2);
      glad(p, span(u, 0.2, 0.32, 1.6, 1.74));
      p.squash += 0.04 * warm;
      hold(p, "L", "heart", span(u, 0, 0.5, 1.5, 2.2));
      hold(p, "R", hello, span(u, 0.04, 0.6, 1.4, 2.16));
      const beat = Math.sin((u - 0.4) * 15) * span(u, 0.4, 0.54, 1.2, 1.4);
      p.Rx += 0.14 * beat;
      p.Rax += 0.7 * beat;
    },
  },
  /** There it is! From his heart to the tip of his flame. */
  back: {
    long: 3.2,
    cues: [
      [0.8, (me) => { me.hop(2.2); me.ripple(1.2, null, 3, 0.5); }],
      [1.5, (me) => me.splash(0.5)],
      [2.7, (me) => me.blink()],
    ],
    run(u, p, me, c) {
      const on = ease((u - 0.3) / 0.4);
      c.well += on;
      c.comes = true;
      c.huddled -= ease((u - 0.06) / 0.56);
      c.flame += (1 - LOW) * on + 0.5 * span(u, 0.6, 0.86, 1.1, 1.7);
      // What is this? Down there!
      p.gazeY -= 0.8 * span(u, 0.04, 0.12, 0.44, 0.54);
      p.eyeH += 0.4 * span(u, 0.04, 0.12, 0.6, 0.74);
      p.nod -= 0.14 * span(u, 0.06, 0.24, 0.42, 0.6);
      p.light += 0.12 * span(u, 0.5, 0.8, 1.4, 2.2);
      p.aura += 0.7 * span(u, 0.5, 0.8, 1.5, 2.6);
      glad(p, ease((u - 0.66) / 0.14), on);
      hold(p, "L", "up", span(u, 0.5, 0.86, 1.9, 2.5));
      hold(p, "R", "up", span(u, 0.54, 0.9, 1.96, 2.56));
      p.roll += 0.12 * Math.sin((u - 0.9) * 9) * span(u, 0.9, 1.1, 1.7, 2);
    },
  },
  stands(p, me, c) {
    const well = clamp(c.well), low = 1 - clamp((c.flame - LOW) / (1 - LOW));
    // The fire goes where it is wanted, and from wherever it is just now.
    const { time } = c.soul;
    const dt = Math.min(0.05, time - (c.last ?? time));
    c.last = time;
    const had = c.fire ?? 0;
    c.fire = c.comes ? had + 3.2 * dt : clamp(c.hope, had - 8 * dt, had + 8 * dt);
    if (c.own !== c.soul.name && (c.fire > 0 || had > 0)) {
      me.becomes(c.own, c.fire - 0.4, { light: 0.95, rise: 1.4 });
      if (c.comes) {
        // While it goes through him he shuts his eyes and folds himself round it.
        p.open *= 1 - smooth(0.6, 1, c.fire) * (1 - smooth(2.7, 3.1, c.fire));
        p.squash -= 0.06 * smooth(0.2, 1.1, c.fire) * (1 - smooth(1.6, 2.4, c.fire));
        p.nod -= 0.16 * smooth(0.2, 1, c.fire) * (1 - smooth(2.4, 3, c.fire));
      }
    }
    me.put({ crown: Math.max(0.05, c.flame) });
    for (const side of SIDES) hold(p, side, (c.edged ? holds : huddles)[side], clamp(c.huddled));
    p.roll += 0.016 * Math.sin(time * 61) * c.shivers;
    p.leanX += 0.008 * Math.sin(time * 53) * c.shivers;
    p.squash -= 0.035 * (1 - well) + 0.015 * c.shivers;
    // What has no flame is less bright all over.
    p.aura *= mix(1, 0.62, low * (1 - well));
    p.light -= 0.05 * low * (1 - well);
  },
};

// ------------------------------------------------------------ lost
// Tiny, in the middle of nowhere. This way? No, that way: out he hops on the right. Where he stood lies a drop of him, he is water after
// all. And in he comes on the left, in good spirits, until he sees what lies there on the floor. It is the same place.
const HOP = 0.32;
/** By hops: how far he is on his way, from 0 to 1, and how high, at every moment. */
function hopping(from, many, high) {
  const STAYS = 0.05; // so long he has the floor under him
  const long = from + many * HOP;
  const at = (t) => Math.min(many - 1, Math.max(0, Math.floor((t - from) / HOP)));
  const air = (t) => clamp((t - from - at(t) * HOP - STAYS) / (HOP - 2 * STAYS));
  return {
    way: softly((t) => (at(t) + air(t)) / many, long + 0.2, 0.07, from - 0.2),
    high: softly((t) => high * 4 * air(t) * (1 - air(t)), long + 0.2, 0.05, from - 0.2),
    /** Pressed when he lands, and long when he is off. */
    press(t) {
      const u = t - from, i = Math.round(u / HOP);
      if (i < 0 || i > many) return 0;
      const v = u - i * HOP;
      return (i < many ? 0.05 * bell(v - 0.1, 0.05) : 0) - (i > 0 ? 0.11 : 0.09) * bell(v - 0.01, 0.045);
    },
    /** 1 while he is on his way. */
    goes: (t) => span(t, from - 0.06, from + 0.12, long - 0.2, long + 0.06),
    lands: (much) => Array.from({ length: many }, (_, i) => [from + (i + 1) * HOP + 0.01, (me) => me.splash(much)]),
  };
}
const spot = (c) => 0.42 * (c.side + 0.3); // where he stood, and there it still lies
const stood = (c) => -0.58 * (c.side + 0.3); // and there he stands before it
const outOf = hopping(1.06, 4, 0.34);
const into = hopping(2.72, 4, 0.34);
const onceMore = [hopping(0.3, 4, 0.34), hopping(2.1, 4, 0.34)];
const far = (c) => 2 * c.side + 2.5; // where nobody sees him any more
/** A finger into it. */
const dips = as("loose", { x: 1.5, y: 0.6, z: 0.7, ax: 0.8, ay: -0.6, az: 0.2, px: -0.2, py: -0.8, pz: 0.3, ex: 0.6, ey: 0.8, ez: -0.4, open: 0.35, curl: 0.35, reach: 1.7 });
const lost = {
  who: "dew",
  other: "himself",
  still: 5.6,
  // round: he goes out into the mist at the sides, and not before.
  view: ({ top: high, side }) => ({ high: Math.max(high + 0.5, 2.2), wide: 2 * side + 3.2, over: 0.5, round: { at: 0.45, high: 1.2, from: 0.7 } }),
  // x, y: where he is. walks: he is on his way. sees: how much he looks at what lies there. asks: a hand behind his head.
  says: { x: 0, y: 0, walks: 0, sees: 0, asks: 0 },
  story: {
    long: 6.3,
    cues: [
      [0.84, (me) => me.blink()],
      ...outOf.lands(0.3), ...into.lands(0.3),
      // It hops a little as he comes down beside it, as things do.
      [4.02, (me, c) => c.them.hop(1.1)],
      [4.6, (me) => me.blink()],
      [5.8, (me) => me.blink()],
    ],
    run(t, p, me, c) {
      c.x += t < 2.55 ? mix(spot(c), far(c), outOf.way(t)) : mix(-far(c), stood(c), into.way(t));
      c.y += outOf.high(t) + into.high(t);
      p.squash += outOf.press(t) + into.press(t);
      c.walks += outOf.goes(t) + into.goes(t);
      // Where is he? There is nothing on this side, and nothing on that.
      const alone = span(t, -1, -0.5, 0.92, 1.2);
      hold(p, "L", "clasp", alone);
      hold(p, "R", "over", alone);
      p.gazeX += -0.9 * span(t, -1, -0.5, 0.28, 0.36) + 0.9 * span(t, 0.36, 0.44, 0.76, 0.84);
      p.yaw += -0.36 * span(t, -1, -0.5, 0.26, 0.5) + 0.36 * span(t, 0.3, 0.54, 0.74, 0.98);
      p.roll += -0.1 * span(t, -1, -0.5, 0.26, 0.5) + 0.1 * span(t, 0.3, 0.54, 0.74, 0.98);
      // What is this? He knows this.
      const oh = span(t, 3.98, 4.06, 4.4, 4.5);
      c.sees += span(t, 3.96, 4.04, 4.48, 4.56);
      p.eyeH += 0.5 * oh;
      p.eyeW += 0.16 * oh;
      p.leanX += 0.14 * span(t, 4.04, 4.3, 4.44, 4.7) - 0.06 * bell(t - 4.02, 0.06);
      hold(p, "L", "chin", span(t, 4.04, 4.36, 5.02, 5.36));
      hold(p, "R", "chin", span(t, 4.0, 4.32, 5.06, 5.4));
      // There he came from. There he went.
      p.gazeX += -0.95 * span(t, 4.56, 4.64, 4.78, 4.86) + 0.95 * span(t, 4.84, 4.92, 5.06, 5.14);
      p.yaw += -0.4 * span(t, 4.58, 4.74, 4.78, 4.96) + 0.4 * span(t, 4.86, 5.02, 5.06, 5.26);
      // Well.
      hold(p, "L", "shrug", span(t, 5.08, 5.42, 5.84, 6.24));
      hold(p, "R", "shrug", span(t, 5.12, 5.46, 5.96, 6.1));
      p.squash += 0.04 * span(t, 5.1, 5.4, 5.7, 6);
      p.roll += 0.15 * ease((t - 5.12) / 0.4);
      p.slant -= 0.16 * ease((t - 5.06) / 0.3);
      c.asks += ease((t - 5.76) / 0.5);
    },
  },
  small: [
    // This way? That way?
    {
      long: 2.1, cues: [[1.3, (me) => me.blink()]],
      run(u, p) {
        p.gazeX += -0.95 * span(u, 0, 0.08, 0.5, 0.58) + 0.9 * span(u, 0.58, 0.66, 1.1, 1.18);
        p.yaw += -0.3 * span(u, 0.04, 0.24, 0.46, 0.66) + 0.3 * span(u, 0.6, 0.82, 1.08, 1.32);
      },
    },
    // It is still there. Is it?
    {
      long: 2.2, cues: [[0.62, (me, c) => { c.them.splash(0.3); c.them.hop(0.9); }], [1.6, (me) => me.blink()]],
      run(u, p, me, c) {
        c.sees += span(u, 0, 0.1, 1.3, 1.4);
        p.leanX += 0.1 * span(u, 0.06, 0.36, 1.2, 1.6);
        hold(p, "R", dips, span(u, 0.26, 0.58, 0.66, 1.1));
        c.asks -= span(u, 0.1, 0.5, 1.2, 1.7);
      },
    },
    // Then once more. Out he goes, and there he is again.
    {
      long: 4.6,
      cues: [...onceMore[0].lands(0.3), ...onceMore[1].lands(0.3), [3.9, (me) => me.blink()]],
      run(u, p, me, c) {
        c.x += u < 1.86 ? mix(0, far(c) - stood(c), onceMore[0].way(u)) : mix(-far(c) - stood(c), 0, onceMore[1].way(u));
        c.y += onceMore[0].high(u) + onceMore[1].high(u);
        p.squash += onceMore[0].press(u) + onceMore[1].press(u);
        c.walks += onceMore[0].goes(u) + onceMore[1].goes(u);
        c.asks -= span(u, 0, 0.3, 3.9, 4.4);
        c.sees += span(u, 3.36, 3.44, 3.76, 3.84);
        p.squash -= 0.06 * span(u, 3.5, 3.8, 3.9, 4.4);
      },
    },
  ],
  /** Clicked: oh! Somebody! */
  poke: {
    long: 2.5, cues: [[0.02, (me) => me.hop(2.6)], [1.8, (me) => me.blink()]],
    run(u, p, me, c) {
      const up = span(u, 0, 0.2, 1.5, 2.1);
      c.asks -= up;
      p.eyeH += 0.4 * span(u, 0, 0.08, 0.4, 0.52);
      p.roll -= 0.14 * up;
      glad(p, span(u, 0.42, 0.54, 1.5, 1.64), up);
      const beat = Math.sin((u - 0.5) * 16) * span(u, 0.46, 0.6, 1.2, 1.4);
      hold(p, "L", hello, span(u, 0.1, 0.42, 1.34, 1.84));
      p.Lx += 0.14 * beat;
      p.Lax += 0.7 * beat;
    },
  },
  /** He is where he wanted to be after all. */
  back: {
    long: 2.4, cues: [[0.2, (me) => me.hop(3)], [0.9, (me) => me.hop(2.2)]],
    run(u, p, me, c) {
      const on = ease(u / 0.24);
      c.asks -= on;
      p.roll -= 0.14 * on;
      p.slant += 0.16 * on;
      glad(p, ease((u - 0.2) / 0.12), on);
      hold(p, "L", "up", span(u, 0.1, 0.4, 1.4, 1.9));
      hold(p, "R", "up", span(u, 0.14, 0.44, 1.46, 1.96));
    },
  },
  stands(p, me, c) {
    me.put({ x: c.x, y: c.y });
    const goes = clamp(c.walks);
    p.turn += 0.8 * goes;
    p.gazeX += 0.3 * goes;
    p.gazeY += 0.2 * goes;
    p.leanX += 0.05 * goes;
    const up = clamp(3 * c.y);
    for (const side of SIDES) hold(p, side, "flap", 0.8 * up);
    const sees = clamp(c.sees);
    p.gazeX += 0.8 * sees;
    p.gazeY -= 0.85 * sees;
    p.yaw += 0.4 * sees;
    p.nod -= 0.3 * sees;
    hold(p, "R", "nape", clamp(c.asks));
  },
  /** The drop: only a head, without a face. */
  side(t, p, me, c) {
    const { seat, head, size = 1, hover = 0 } = me.rig.form.build;
    const small = 0.153 / (head.w * size);
    me.put({ x: spot(c), y: -small * size * seat[1] - hover, z: -0.24, size: small, only: 1, plain: 1, crown: 0 });
    p.eyes = 0;
    p.aura += 0.3;
    p.light += 0.06;
  },
};

// ------------------------------------------------------------ and how they are played
/**
 * A scene: `who` plays it, and what beside him is another (`other`; or a second one of `himself`). `story` is told once, `small` are the things he does afterwards,
 * `poke` when somebody clicks on him, `back` when what was missing is there again. Each of these is a play: { long, cues: [[when,
 * (me, c) => ...]], run(t, p, me, c) }, and where two of them go on at once each says its share: in the pose p, and in c, which begins
 * with what is in `says`. `ready` is told once when he has taken his first pose. `stands` puts all of it together. still: the best moment, for whoever wants no motion. view: how much of the stage
 * has to be seen for somebody of that size.
 */
export const scenes = { nothing, search, done, locked, offline, broken, lost };
export const moods = Object.keys(scenes);

const RESTS = [3.4, 6, 9, 14, 20, 30, 45]; // seconds between the small things: more and more of them, so that nobody is kept from reading
const READY = 36; // steps in which he takes his first pose, before anybody sees him
const HOLDS = 1.1; // so long after the last of them he still breathes, before his time runs out
/** Clicked, and everything is well again already. */
const again = { long: 1.2, cues: [[0, (me) => me.hop(1.7)]], run() {} };

/** Everybody who is needed when this one plays it: as who he begins, and who else. */
export function castOf(mood, name = scenes[mood].who) {
  const { cold, other } = scenes[mood];
  return [...(cold ? [coldOf(name)] : []), name, ...(other ? [other === "himself" ? name : other] : [])];
}
/** How far he reaches to either side with his arms down, on the stage. */
function sideOf({ build, surface }) {
  let side = 0;
  for (let i = 0; i < 12; i++) for (let j = 0; j <= 16; j++) side = Math.max(side, Math.abs(surface.at(i / 12, j / 16)[0]));
  return side * (build.size ?? 1);
}

export function createEmpty(mood, { name = null, seed = 1 } = {}) {
  const scene = scenes[mood];
  const { story, says = {} } = scene;
  const own = name ?? scene.who;
  const soul = createSoul(castOf(mood, own)[0], { seed });
  const other = scene.other ? createSoul(castOf(mood, own).at(-1), { seed: seed + 4 }) : null;
  const c = { soul, own, side: sideOf(soul.rig.form), sight: 0, apart: 0, ...says }; // sight: how far to his right or left whoever is there is looking
  c.apart = c.side + 0.42;
  let t = 0; // how far the story is
  let ahead = -READY / 30; // so much of it was left out
  let ready = false;
  let told = 0; // how many of its cues have been given
  // What he does besides, now that it is told: since when, and how many of its cues have been given. What `back` ends with stays.
  const small = { play: null, from: 0, told: 0 };
  const well = { play: null, from: 0, told: 0 };
  let next = 0;
  let rests = 0;
  let waits = RESTS[0];
  let last = story.long; // when he last did anything
  let flow = 1; // how fast his time goes. At rest it runs out, and then nothing has to be painted any more
  let looks = 0; // so much longer he is busy with whoever is there
  let ended = null; // whom `back` has promised to say so

  /** Gives what cues have come up. One that he has long passed is left out. */
  function cues(list, n, now, me) {
    for (; n < list.length && list[n][0] <= now; n++) if (now < list[n][0] + 0.3) list[n][1](me, c);
    return n;
  }
  function acts(what, now) {
    what.play = now;
    what.from = t;
    what.told = 0;
  }
  function plays(what, p, me) {
    if (!what.play) return;
    what.told = cues(what.play.cues, what.told, t - what.from, me);
    what.play.run(t - what.from, p, me, c);
  }
  const busy = () => t < story.long || small.play !== null || looks > 0 || (well.play !== null && t - well.from < well.play.long);
  soul.play({
    long: Infinity, feelings: scene.feelings ?? [], blinks: [],
    run(now, p, me) {
      t = Math.max(0, now + ahead);
      for (const k in says) c[k] = says[k];
      hold(p, "L", "rest");
      hold(p, "R", "rest");
      told = cues(story.cues, told, t, me);
      story.run(t, p, me, c);
      plays(well, p, me);
      if (ended && t - well.from > well.play.long) {
        ended();
        ended = null;
      }
      if (small.play && t - small.from > small.play.long) {
        small.play = null;
        last = t;
      }
      plays(small, p, me);
      scene.stands(p, me, c);
    },
  });
  // Something so small would be squeezed flat by its own speed.
  other?.play({
    long: Infinity, feelings: [], blinks: [], firm: 1,
    run(now, p, me) {
      c.them = me;
      scene.side(t, p, me, c);
    },
  });

  const souls = other ? [soul, other] : [soul];
  return {
    mood, soul, scene,
    souls,
    /** Whether he stands quite still, and need not be painted. */
    get still() { return flow === 0; },
    get time() { return t; },
    get telling() { return t < story.long; },
    /** So many seconds go by for whoever looks at him. Says how many that is for him: none while he rests. */
    pass(dt) {
      if (busy()) last = Math.max(last, t);
      else if (flow === 0 && !well.play && (waits -= dt) <= 0) {
        acts(small, scene.small[next++ % scene.small.length]);
        waits = RESTS[Math.min(++rests, RESTS.length - 1)];
      }
      looks = Math.max(0, looks - dt);
      const goal = busy() || t - last < HOLDS ? 1 : 0;
      flow += (goal - flow) * (1 - Math.exp(-dt * (goal ? 12 : 3.2)));
      if (Math.abs(goal - flow) < (goal ? 0.005 : 0.03)) flow = goal;
      return dt * flow;
    },
    step(dt, cam, screen) {
      for (let i = ready ? 0 : -READY; i <= 0; i++) {
        for (const s of souls) s.step(i < 0 ? 1 / 30 : dt, cam, screen);
        if (i === -READY / 2) scene.ready?.(c);
      }
      ready = true;
    },
    /** Somebody is there: right and up from -1 to 1, and how much that matters. He has eyes for him once the story is told. */
    look(x, y, on) {
      const much = t < story.long ? 0 : 0.75 * on;
      soul.look(x, y, much);
      c.sight = x * much;
      looks = 1.1;
    },
    /** He was clicked on. */
    poke() {
      if (t < story.long || small.play === scene.poke || (well.play && t - well.from < well.play.long)) return;
      acts(small, well.play ? again : scene.poke);
    },
    /** What was missing is there again. Comes true when he has been glad of it. */
    back() {
      if (!scene.back || well.play) return Promise.resolve();
      ahead += Math.max(0, story.long - t);
      t = Math.max(t, story.long);
      small.play = null;
      acts(well, scene.back);
      return new Promise((done) => (ended = done));
    },
  };
}
