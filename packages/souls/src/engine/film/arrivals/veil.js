// Veil: a thread of light is let down out of the dark. It starts to turn, and it spins itself into a veil and the veil into
// somebody. Then she has to wait until the world has stopped turning: she opens one eye, to see if it has.
import { bell, span } from "../acts.js";
import { TAU, clamp, ease, mix, smooth } from "../math.js";
import { hold } from "../poses.js";
import { pressed, pressedHead, rail, softly } from "./lines.js";

// Her build (souls/veil.js). The thread is her head, drawn out long and thin, with her body wound up in it.
const SEAT = 1.95; // the lowest point of her head
const HALF = 0.38; // half its height
const WIDE = 0.41; // half its width
const HOVER = 0.14;
const ROUND = 0.392; // half of it all round
const TAIL = 0.1; // the lowest point of her
const HOME = SEAT + HALF; // the middle of her head, where she hangs

const SPIN = 0.42;
const LAST = 2.5; // how long she turns
const TURNS = 2.44; // so that her tail comes loose where nobody sees it, behind the thread
const WOVEN = 1.95; // all of her is there
const EYE = 3.12;
const START = EYE + 1.0;
const TIDY = START + 0.3;
const NAME = TIDY + 0.86;
const LONG = NAME + 2.6;

/**
 * How far round she still has to go. A thread turns fast; and when her arms go out she slows down, as every dancer does. At the
 * end she goes a little too far and comes back.
 */
const round = softly((t) => {
  const x = clamp((t - SPIN) / LAST);
  const v = Math.max(0, t - SPIN - 0.7 * LAST);
  return -TAU * TURNS * (1 - x * x) ** 6 + 0.36 * Math.exp(-2.2 * v) * Math.sin(4 * v);
}, START, 0.36);
/** Her head does as a dancer's: it keeps its face to you while the rest of her still goes round, and only comes after a little. */
const faces = rail([[0, -0.95], [1.2, -0.95], [1.96, 0]], 0.24);
const facing = softly((t) => (faces(t) - round(t)) * (1 - ease((t - 1.96) / 0.6)), 3, 0.08);
/** How fast she turns, for whatever has to come after. */
const fast = (t) => (round(t + 0.02) - round(t - 0.02)) / 0.04;

// The thread: how long it is, half how thick, and where its upper end hangs. In the end these are the measures of her head.
const long = rail([[0, 0.1], [0.5, 2.7], [0.94, 2.58], [1.18, 1.55], [1.4, 0.92], [1.74, 2 * HALF]], 0.2);
const thick = rail([[0, 0.02], [0.44, 0.026], [0.8, 0.032], [1.16, 0.09], [1.4, 0.21], [1.8, WIDE]], 0.2);
const top = rail([[0, 3.07], [0.5, 3.04], [1.1, 3], [1.84, HOME + HOVER + HALF + 0.24], [2.62, HOME + HOVER + HALF - 0.05], [3.4, HOME + HOVER + HALF]], 0.3);
// The thread and she are of the same length. So its two ends stay where they are while it opens: above it draws itself together into
// her head, and below the veil runs out of it, just as far as the thread went. That grows wide, and her arms come last.
const end = rail([[0.84, 0.4], [1.0, 0.16], [1.1, 0.18], [1.34, 0.4]], 0.12); // its point is so thin at first that nobody would see it
const wound = rail([[1.24, 1], [WOVEN, 0]], 0.2);
const loose = rail([[0.86, -0.7], [1.0, -0.45], [1.22, 0.72], [1.34, 0.7], [1.74, 0]], 0.14); // slim inside the thread, and then as wide as the head it runs out of
const tight = rail([[0.8, 1], [1.04, 1.36], [1.24, 1.34], [1.72, 1]], 0.16); // wound up she is longer
/** The other way round through a smoothstep (shaders.js, `placed`). */
const unstep = (y) => 0.5 - Math.sin(Math.asin(1 - 2 * clamp(y)) / 3);
const zoom = rail([[0, 0.98], [1.12, 0.96], [1.9, 0.9], [EYE - 0.3, 0.96], [EYE + 0.55, 1.12], [START, 1.15], [NAME, 1.02], [LONG, 1]], 0.4);
const high = rail([[0, 1.56], [1.12, 1.56], [1.9, 1.52], [EYE - 0.3, 1.56], [EYE + 0.55, 1.68], [START, 1.7], [NAME, 1.42], [LONG - 0.8, 1.32]], 0.4);
// Oh! She jumps up a little in the air, and sinks back.
const oh = softly((t) => (t < START ? 0 : Math.exp(-3.4 * (t - START)) * Math.sin(7 * (t - START))), LONG, 0.16);

const place = (at, aim, palm, elbow, reach, curl = 0) => ({
  x: at[0], y: at[1], z: at[2], ax: aim[0], ay: aim[1], az: aim[2], px: palm[0], py: palm[1], pz: palm[2],
  ex: elbow[0], ey: elbow[1], ez: elbow[2], reach, open: 1, curl, lift: 0, head: 0,
});
// Flung out and up by the turning, as a dancer carries them.
const FLUNG = place([1.5, 1.92, 0.1], [0.78, 0.62, 0], [0, -0.6, 0.8], [0.55, -0.85, -0.3], 1.06);
// And then out to the sides, as on a rope.
const EVEN = place([1.6, 1.44, 0.3], [0.95, 0.24, 0.06], [0.05, -0.36, 0.93], [0.4, -0.8, -0.35], 1.04, 0.04);
// High on her heart, her elbow down: so nothing of her sticks out.
const HEART = place([0.1, 1.32, 1.14], [-0.84, 0.5, 0.05], [0, 0, -1], [1, -0.7, 0.1], 1.24, 0.1);
const LOW = place([1.5, 1.0, 0.1], [0.82, -0.5, 0], [0, -0.4, 0.9], [0.5, 0.1, -0.5], 1);
// She strokes her folds straight: from her ribs down along the side where the veil runs out.
const RIBS = place([0.78, 1.36, 0.8], [-0.86, -0.46, 0.12], [-0.1, -0.05, -0.99], [1, -0.1, 0.1], 1.04, 0.12);
const FOLDS = place([1.3, 0.62, 0.42], [0.24, -0.96, 0.1], [-0.72, -0.1, -0.68], [1, 0.05, -0.1], 1.0, 0.06);
const OPENED = place([1.46, 1.34, 0.56], [0.92, 0.32, 0.12], [-0.05, 0.66, 0.74], [0.35, -1, -0.1], 1.04, 0.08);

export default {
  long: LONG,
  named: NAME + 0.62,
  // One change only: when she sees you, her heart lights up.
  feelings: [[0, "calm"], [START + 0.3, "happy", 0.5], [LONG - 1.15, "calm"]],
  blinks: [TIDY + 0.62, NAME + 1.02],
  camera: (t) => ({ zoom: zoom(t), at: [0, high(t), 0] }),
  run(t, p, me) {
    const body = me.body;
    me.at(0, () => {
      me.set("upper", 0.9);
      me.set("lower", 0.9);
      me.set("glow", 0);
      me.set("light", 1.5);
      me.set("aura", 0);
    });

    // ---------------------------------------------------------- a thread, and out of it a veil
    const length = long(t);
    const w = thick(t);
    // Her head keeps its volume, whatever its shape: so its length and its width together say how large she is.
    const tall = ((length * WIDE) / (2 * HALF * w)) ** (2 / 3);
    const size = (w * Math.sqrt(tall)) / WIDE;
    const thread = t < 1.98;
    if (thread) {
      me.set("squash", tight(t));
      me.set("wide", loose(t));
      const own = pressed(me);
      me.set("headSquash", tall / (1 + (own - 1) * 0.35));
    }
    const own = pressed(me);
    const head = HALF * pressedHead(me);
    const seat = top(t) + 0.12 * oh(t) - 2 * head * size; // the lower end of her head
    const tail = seat - size * own * (SEAT - TAIL);
    const only = thread ? mix(1, (1.1 * wound(t) + unstep((end(t) - tail) / (seat + size * (head - 0.3 * ROUND) - tail))) / 2.1, ease((t - 0.84) / 0.13)) : 0;
    // Let down out of the dark it swings a little, less and less.
    const swings = 0.05 * Math.sin(TAU * 1.15 * t) * ease(t / 0.3) * (1 - ease((t - 0.5) / 0.7));
    me.put({
      x: swings,
      y: seat - 0.1 * span(t, NAME + 0.1, NAME + 0.56, NAME + 0.62, NAME + 1.2) - size * SEAT * own - HOVER,
      size, only, bare: 0.9 * (1 - ease((t - 1.36) / 0.9)), turn: round(t), plain: 1 - ease((t - 1.56) / 0.5), crown: 0.012 + 0.888 * ease((t - 1.42) / 0.56) + 0.1 * ease((t - 1.9) / 0.6) + 0.22 * bell(t - 2, 0.16),
    });
    if (thread) {
      p.squash = tight(t);
      p.headSquash = 1;
      p.leanX = p.leanZ = p.tilt = p.nod = p.roll = p.yaw = 0;
    }
    if (t < 2.7) {
      p.yaw = facing(t);
      me.set("yaw", p.yaw);
    }
    // Only light at first, and of one colour; her own come as she opens.
    p.light = mix(1.5 + 0.8 * span(t, 0.5, 1, 1.24, 1.7), p.light, smooth(1.3, 2.5, t));
    p.aura *= smooth(0.9, 2, t);

    // The veil comes after her: it drags while she turns, and winds itself round her when she stops.
    p.twist += (0.06 + 0.12 * smooth(0.3, 0.6, only)) * fast(t) * smooth(0.95, 1.2, t) * (1 - smooth(START - 0.6, START - 0.2, t));
    if (thread) p.wide = loose(t);
    p.squash += 0.07 * bell(t - 1.74, 0.22) - 0.03 * bell(t - 2.32, 0.3);

    // For her the world goes on turning. She rides on it with her eyes shut and her arms out, and it takes a while.
    const v = Math.max(0, t - 2.2);
    const dizzy = ease(v / 0.5) * (1 - ease((t - 2.95) / 0.95));
    const go = 6.7 * v - 0.9 * v * v;
    p.leanX += 0.27 * dizzy * Math.cos(go);
    p.leanZ += 0.13 * dizzy * Math.sin(go);
    p.roll -= 0.44 * dizzy * Math.cos(go - 0.8);
    p.nod += 0.2 * dizzy * Math.sin(go - 0.8);

    // ---------------------------------------------------------- her eyes
    const face = smooth(1.3, 1.56, t); // there as soon as there is a head
    p.upper = mix(0.9, p.upper, face);
    p.lower = mix(0.9, p.lower, face);
    p.glow *= face;
    // One eye first. It goes round once with the world, slower and slower, and what it comes to rest on is you.
    const shut = 1 - smooth(EYE, EYE + 0.18, t);
    const wakes = ease((t - START) / 0.1);
    p.open = mix(mix(0.72 + 0.24 * smooth(EYE + 0.5, EYE + 0.9, t), 0, shut), p.open, wakes);
    p.bend -= 0.5 * shut;
    p.winkR = smooth(EYE - 0.1, EYE + 0.06, t) * (1 - wakes);
    const x = clamp((t - EYE - 0.12) / 0.78);
    const swim = (1 - x) ** 0.7 * smooth(EYE + 0.06, EYE + 0.16, t);
    const angle = Math.PI - TAU * 1.25 * (1 - (1 - x) ** 2);
    p.gazeX += 0.95 * swim * Math.cos(angle);
    p.gazeY += 0.8 * swim * Math.sin(angle);
    // Oh. Somebody is there.
    const start = span(t, START, START + 0.1, START + 0.24, START + 0.54);
    p.eyeH += 0.36 * start;
    p.eyeW += 0.15 * start;
    p.leanZ -= 0.09 * start;
    p.headUp += 0.05 * start;
    me.at(START, () => body.push("squash", 1.3));

    // ---------------------------------------------------------- her hands
    // Where nothing holds them they go home by themselves.
    hold(p, "L", "rest");
    hold(p, "R", "rest");
    const n = t - NAME;
    const f = t - TIDY;
    const balance = 0.36 * dizzy * Math.cos(go + 0.5);
    if (f < 0) {
      // They only come out of her when she has nearly turned round to you, and go up by the outside, like wings.
      hold(p, "L", LOW);
      hold(p, "R", LOW);
      hold(p, "L", FLUNG, ease((t - 1.64) / 0.42));
      hold(p, "R", FLUNG, ease((t - 1.69) / 0.42));
      hold(p, "L", EVEN, ease((t - 2.24) / 0.5));
      hold(p, "R", EVEN, ease((t - 2.32) / 0.5));
      p.Ly += balance;
      p.Ry -= balance;
      p.Lay += 0.6 * balance;
      p.Ray -= 0.6 * balance;
    }
    // One goes to her heart, and stays there.
    if (n < 1.7) hold(p, "R", HEART, ease((t - START - 0.02) / 0.34));

    // The other makes her herself again: one stroke along her folds, with her eyes on it, and the veil shakes itself out.
    if (f < 0.98) {
      hold(p, "L", RIBS, ease((t - START - 0.08) / 0.34));
      hold(p, "L", FOLDS, ease((f - 0.3) / 0.32));
    }
    const looks = span(f, 0.04, 0.14, 0.62, 0.74);
    p.gazeY -= 0.8 * looks;
    p.gazeX -= 0.55 * looks;
    p.nod -= 0.26 * span(f, 0.08, 0.38, 0.6, 0.9);
    p.yaw -= 0.24 * span(f, 0.08, 0.38, 0.6, 0.9);
    p.roll -= 0.14 * span(f, 0.08, 0.4, 0.6, 0.96);
    p.leanX += 0.08 * span(f, 0.1, 0.42, 0.56, 0.94);
    // Her shoulders stay where they are, and all the rest of her swings round under them.
    const swish = 0.95 * span(f, 0.3, 0.56, 0.58, 0.86) - 0.4 * span(f, 0.58, 0.86, 0.88, 1.3);
    p.turn += swish;
    p.twist -= swish;
    me.at(TIDY + 0.44, () => {
      me.loose.push("swayX", -1.4);
      me.ripple(0.5, [-0.3, 1.2, 0.4], 3.6, 0.4);
    });

    // And then as if nothing had happened: she bows a little, and draws the curtain aside: there is her name.
    if (n < 1.6) hold(p, "L", OPENED, ease((n - 0.18) / 0.52));
    const show = span(n, 0.3, 0.78, 1.5, 2.2);
    const bow = span(n, 0.08, 0.56, 0.62, 1.16);
    p.leanZ += 0.3 * bow;
    p.nod -= 0.26 * bow;
    p.open *= 1 - 0.75 * span(n, 0.3, 0.46, 0.6, 0.78);
    p.gazeX += 0.4 * span(n, 0, 0.07, 0.24, 0.3) - 0.85 * span(n, 0.28, 0.36, 0.86, 0.94);
    p.yaw += 0.16 * span(n, 0.04, 0.24, 0.26, 0.5) - 0.36 * span(n, 0.3, 0.6, 0.84, 1.24);
    p.turn += 0.12 * span(n, 0, 0.3, 0.32, 0.6) - 0.12 * show;
    p.twist += 0.16 * span(n, 0, 0.3, 0.32, 0.64) - 0.16 * show;
    p.leanX += 0.05 * span(n, 0, 0.3, 0.32, 0.6) - 0.08 * show;
    p.roll += 0.2 * span(n, 0.86, 1.26, 1.56, 2.2);
    p.nod += 0.08 * span(n, 1.0, 1.3, 1.5, 2.2);

    // She smiles with her whole face; and at the end she looks at you with open eyes, and keeps the smile.
    const smile = span(t, NAME - 0.2, NAME + 0.02, NAME + 0.92, NAME + 1.18);
    const open = span(n, 0.92, 1.18, 1.8, 2.24);
    p.open = mix(mix(p.open, 0.36, smile), 0.96, open);
    p.bend = mix(mix(p.bend, 1.45, smile), 0.5, open);
    p.eyeW = mix(mix(p.eyeW, 1.2, smile), 1.04, open);
    p.lower += 0.2 * open;
    p.cheek = Math.max(p.cheek, smile, 0.8 * open);
  },
};
