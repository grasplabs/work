// A spark, and it goes out. Then it catches, and he is there, much too tall for a moment. A draught takes hold of his
// flame; he shelters it with both hands. Still lit! And off he goes: he cannot wait to begin.
import { bell, span } from "../acts.js";
import { TAU, clamp, ease, mix, smooth } from "../math.js";
import { flatHands, hold } from "../poses.js";
import build from "../souls/flare.js";
import { once, pressed, pressedHead, rail } from "./lines.js";

const NONE = 0.004;
const CATCH = 1.52; // the moment he takes fire
const TALL = CATCH + 0.5; // and then he is all there
const DRAUGHT = 2.62;
const STILL_LIT = 3.68;
const NAME = 4.56;
// Until he catches he is only his head, and tiny: struck, burning thin, dying, one last wisp that floats up, dark, a glow again
// that draws itself in; and up he shoots.
const size = rail([[0.03, NONE], [0.2, 0.29], [0.31, 0.235], [0.48, 0.25], [0.74, 0.075], [0.88, 0.07], [1.06, NONE], [1.28, NONE], [1.41, 0.1], [CATCH - 0.01, 0.058], [CATCH + 0.18, 0.42], [TALL, 1]], 0.07);
const wisp = rail([[0.7, 0], [1.08, 0.5], [1.12, 0.5], [1.26, 0]], 0.08);
// It bends down to the spark, and goes back while it is dark: so there is room for him when he comes.
const zoom = rail([[0, 2.1], [0.92, 2.1], [1.44, 1.3], [TALL - 0.06, 0.86], [2.3, 0.9], [2.9, 1], [3.3, 1.06], [3.86, 0.94], [4.7, 1], [6.7, 1]], 0.36);
const high = rail([[0, 0.52], [0.92, 0.52], [1.44, 1.08], [TALL - 0.06, 1.44], [2.3, 1.4], [2.9, 1.32], [3.3, 1.38], [3.86, 1.4], [4.7, 1.32], [6.7, 1.32]], 0.36);

// His build (souls/flare.js), in his own measures.
const OWN = build.size ?? 1;
const [, SEAT] = build.seat;
const { w, h: HALF, d } = build.head;
const ROUND = (w + HALF + d) / 3;
const FOOT = build.body.line[0][1]; // his body begins this far up
const TOP = Math.max(...build.body.line.map((l) => l[1]));
const DRAWN = (1.1 * (1 - FOOT / TOP)) / 2.1; // so far his body can be drawn up into his head with his foot still where it was
/** The other way round through a smoothstep. */
const unstep = (y) => 0.5 - Math.sin(Math.asin(1 - 2 * clamp(y)) / 3);

// Round the flame on his head, one hand on either side, and the flame between them. You see the backs of them: from its edge a mitt is only a stick.
const cup = { ...flatHands.cheeks, x: 0.74, y: 2.46, z: 0.5, ax: -0.32, ay: 0.93, az: 0.05, px: -0.3, py: -0.1, pz: -0.95, ex: 1, ey: -0.5, ez: 0.1, reach: 1.3, open: 1, curl: 0.32, head: 1 };
const peep = { ...cup, x: 1.12, y: 2.36, z: 0.55, ax: 0.35, ay: 0.92, curl: 0.12 };
// He has turned from the draught, so his right one has to turn further. On the way there and back its palm goes past him and never through nought.
const cupR = { ...cup, px: 0.1, pz: -0.99 };
const peepR = { ...peep, px: 0.1, pz: -0.99 };
const flung = { ...flatHands.up, x: 1.31, y: 2.11, z: 0.35, ax: 0.4, ay: 0.92 };
// Going up they pass by the outside, and not across his face.
const aside = { ...flatHands.wide, x: 1.44, y: 1.7, z: 0.36, ax: 0.6, ay: 0.8 };
const lowered = { ...flatHands.wide, x: 1.62, y: 1.16, z: 0.24, ax: 0.88, ay: -0.3, ey: 0.2, ez: -0.4 };
const [asideR, loweredR] = [aside, lowered].map((h) => ({ ...h, px: -0.8, py: 0, pz: 0.45 }));
const coil = { ...flatHands.heart, x: 0.15, y: 1.31, z: 1.12 };
const name = { ...flatHands.show, x: 1.31, y: 1.71, z: 0.95, ax: 0.88, ay: 0.46, az: 0.2 };

const SIDES = ["L", "R"];
const cues = [
  [0.05, (me) => me.splash(0.22, [0, 0])],
  // He takes fire: up off the floor, stretched, everything flung out; and down again, and back to size.
  [CATCH + 0.02, (me) => {
    me.hop(2.7);
    me.body.push("squash", 2.2);
    me.ripple(1.1, [0, 0.15, 0.5]);
    me.splash(0.9);
  }],
  // A draught, from the side of the name. It takes his flame, his head and his tail along.
  [DRAUGHT, (me) => {
    me.loose.push("swayX", 1.1);
    me.loose.push("bellyX", 0.9);
  }],
  // Still lit. The relief runs down him from the flame, and he laughs with all of his face.
  [STILL_LIT, (me) => {
    me.ripple(1, [0, 2.5, 0.2], 4.2, 0.5);
    me.hop(1.35);
  }],
];

export default {
  long: 6.7,
  named: NAME + 0.22,
  // His own colours all the way: he is a fire. What he feels is in how brightly he burns.
  feelings: [[0, "calm"]],
  blinks: [2.16, NAME - 0.26],
  camera: (t) => ({ zoom: zoom(t), at: [-0.1 * span(t, 4.4, 5, 5.6, 6.6), high(t), 0] }),
  run(t, p, me) {
    once(cues, t, me);
    const lit = t - CATCH;
    const spark = 1 - ease((lit + 0.04) / 0.2);
    // A flame is never still, a small one least of all.
    const lick = Math.sin(t * 21) * 0.6 + Math.sin(t * 34 + 1) * 0.4;
    const large = size(t) * (1 + 0.07 * lick * spark);
    const gust = span(t, DRAUGHT, DRAUGHT + 0.2, STILL_LIT - 0.14, STILL_LIT + 0.06);

    // His foot stays on the floor, and his head goes up from there. His body comes out of it on the way.
    const up = ease((lit - 0.02) / 0.36);
    const own = large * OWN;
    const long = pressed(me);
    const foot = FOOT * long;
    const down = (1 - up) * (SEAT * long + FOOT - foot);
    const inside = clamp(down / (SEAT * long + HALF * pressedHead(me) - 0.3 * ROUND - foot));
    // His flames come after him: too long at first, then too short, and then right.
    const late = Math.max(0, lit - 0.1);
    const flame = mix(1 + 0.9 * Math.exp(-late * 2.7) * Math.cos(late * 7.5), 1.45 + 0.25 * lick, spark);
    me.put({
      size: large, only: DRAWN * (1 - ease((lit - 0.12) / 0.46)) + unstep(inside) / 2.1,
      x: 0.06 * Math.sin(wisp(t) * 13) * smooth(0, 0.1, wisp(t)),
      y: (0.09 + wisp(t)) * (1 - up) - own * (foot + down - FOOT),
      crown: clamp(flame - 0.42 * gust * (0.85 + 0.15 * lick) + 0.36 * span(t, STILL_LIT - 0.02, STILL_LIT + 0.16, STILL_LIT + 0.22, 4.4) + 0.035 * lick * (1 - spark) * (1 - smooth(5.2, 6.2, t)), 0.2, 2),
    });
    // For as long as the draught lasts his flames lie down before it.
    if (gust > 0) me.loose.set("flopX", mix(me.loose.get("flopX"), 0.5 + 0.12 * lick, gust));
    p.headSquash += 0.32 * spark;
    p.roll -= 0.34 * span(t, 0.05, 0.3, 0.55, 0.85);
    p.eyes *= smooth(-0.02, 0.08, lit);
    p.open *= smooth(0.02, 0.12, lit);
    p.light *= mix(1, mix(1.08, 0.55, span(t, 0.48, 0.7, 1.2, 1.4)), spark) + 0.18 * span(lit, 0, 0.12, 0.16, 0.7);
    p.aura += 0.9 * spark + 0.9 * span(lit, 0, 0.16, 0.34, 1.1);

    p.squash += 0.2 * span(lit, 0.02, 0.18, 0.32, 0.54);
    const wow = span(lit, 0.08, 0.2, 0.62, 0.95);
    p.eyeH += 0.36 * wow;
    p.eyeW += 0.15 * wow;
    for (const s of SIDES) {
      const after = s === "L" ? lit : lit - 0.06; // never the two of them in step
      const out = span(after, 0.1, 0.3, 0.48, 0.9);
      hold(p, s, "loose");
      hold(p, s, "flap", 0.8 * span(after, 0.44, 0.74, 0.84, 1.16));
      hold(p, s, flung, out);
      p[`${s}lift`] += 0.08 * out;
    }
    // He looks up at it: that is his.
    const see = span(t, 2.16, 2.3, 2.58, 2.7);
    p.gazeY += 0.9 * see;
    p.nod += 0.3 * see;
    p.roll += 0.1 * see;

    const shiver = Math.sin(t * 46) * gust;
    p.leanX += 0.2 * span(t, DRAUGHT - 0.02, DRAUGHT + 0.14, DRAUGHT + 0.18, DRAUGHT + 0.5) + 0.12 * gust + 0.008 * shiver;
    p.roll += 0.26 * span(t, DRAUGHT - 0.02, DRAUGHT + 0.14, DRAUGHT + 0.22, DRAUGHT + 0.5) + 0.02 * shiver;
    p.light *= 1 - 0.2 * gust;
    p.aura *= 1 - 0.45 * gust;
    // He turns away from it, makes himself small, and holds both hands round the flame.
    const guard = span(t, DRAUGHT + 0.1, DRAUGHT + 0.42, STILL_LIT + 0.06, STILL_LIT + 0.5);
    p.turn += 0.34 * span(t, DRAUGHT + 0.06, DRAUGHT + 0.4, STILL_LIT + 0.1, STILL_LIT + 0.55);
    p.squash -= 0.1 * span(t, DRAUGHT + 0.1, DRAUGHT + 0.4, STILL_LIT - 0.12, STILL_LIT + 0.04);
    p.leanZ += 0.07 * guard;
    p.gazeY += 0.95 * span(t, DRAUGHT + 0.02, DRAUGHT + 0.1, STILL_LIT + 0.02, STILL_LIT + 0.12);
    p.nod += 0.18 * guard;
    p.eyeH += 0.2 * span(t, DRAUGHT + 0.02, DRAUGHT + 0.12, STILL_LIT - 0.12, STILL_LIT);
    hold(p, "L", aside, span(t, DRAUGHT + 0.06, DRAUGHT + 0.3, DRAUGHT + 0.4, DRAUGHT + 0.6));
    hold(p, "R", asideR, span(t, DRAUGHT + 0.12, DRAUGHT + 0.36, DRAUGHT + 0.46, DRAUGHT + 0.66));
    hold(p, "L", cup, span(t, DRAUGHT + 0.2, DRAUGHT + 0.5, STILL_LIT + 0.06, STILL_LIT + 0.5));
    hold(p, "R", cupR, span(t, DRAUGHT + 0.27, DRAUGHT + 0.57, STILL_LIT + 0.1, STILL_LIT + 0.56));
    hold(p, "L", peep, span(t, STILL_LIT - 0.2, STILL_LIT, STILL_LIT + 0.06, STILL_LIT + 0.5));
    hold(p, "R", peepR, span(t, STILL_LIT - 0.12, STILL_LIT + 0.08, STILL_LIT + 0.12, STILL_LIT + 0.56));
    hold(p, "L", lowered, span(t, STILL_LIT + 0.16, STILL_LIT + 0.42, STILL_LIT + 0.42, STILL_LIT + 0.76));
    hold(p, "R", loweredR, span(t, STILL_LIT + 0.22, STILL_LIT + 0.48, STILL_LIT + 0.48, STILL_LIT + 0.82));
    const relief = span(t, STILL_LIT - 0.04, STILL_LIT + 0.14, STILL_LIT + 0.36, STILL_LIT + 0.86);
    p.light += 0.16 * relief;
    p.aura += 0.7 * relief;
    p.chest += 0.05 * span(t, STILL_LIT - 0.02, STILL_LIT + 0.18, STILL_LIT + 0.28, STILL_LIT + 0.78);
    const smile = Math.max(span(t, STILL_LIT - 0.02, STILL_LIT + 0.08, 4.2, 4.34), 0.9 * span(t, 5.24, 5.36, 5.8, 6.1));
    p.open = mix(p.open, 0.38, smile);
    p.bend += 1.4 * smile;
    p.eyeW += 0.2 * smile;
    p.cheek += 0.9 * smile;

    // Eyes to the name, he draws back from it, and then all of him goes there at once.
    const back = span(t, NAME - 0.28, NAME - 0.04, NAME - 0.02, NAME + 0.2);
    const go = span(t, NAME - 0.04, NAME + 0.24, 5.7, 6.45);
    p.gazeX -= 0.95 * span(t, NAME - 0.32, NAME - 0.24, 5.02, 5.1);
    p.yaw -= 0.4 * span(t, NAME - 0.24, NAME, 5.04, 5.32);
    p.turn += 0.3 * back - 0.24 * go;
    p.leanX += 0.08 * back - 0.13 * go;
    p.leanZ += 0.1 * go;
    p.squash += -0.07 * back + 0.035 * go;
    p.roll += 0.06 * back - 0.08 * go;
    hold(p, "L", coil, back);
    hold(p, "L", name, ease((t - NAME + 0.04) / 0.32));
    hold(p, "R", "hips", ease((t - NAME + 0.04) / 0.42));
    p.Llift += 0.05 * go;
    // Then he lets go: first the one, then the other. They sink home by themselves.
    if (t > 5.76) hold(p, "L", "rest");
    if (t > 5.9) hold(p, "R", "rest");
    // And back to you: come on!
    const yes = Math.sin((t - 5.2) * TAU * 2.6) * span(t, 5.2, 5.3, 5.48, 5.64);
    p.nod -= 0.14 * yes;
    p.squash -= 0.012 * yes;
  },
};
