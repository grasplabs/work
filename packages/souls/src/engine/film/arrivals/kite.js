// Kite sails in on the wind, his arms behind him like the tails of a kite. A gust takes him head over heels, and he stops dead:
// in his place, perfectly straight, both arms out, and proud of it. Only upside down. Then he sees the floor.
import { bell, span } from "../acts.js";
import { clamp, ease, mix, smooth } from "../math.js";
import { flatHands, hold } from "../poses.js";
import build from "../souls/kite.js";
import { flight, once, rail } from "./lines.js";

const SIDES = ["L", "R"];
const HALF = Math.PI; // half a turn
const moved = (name, by) => {
  const h = { ...flatHands[name] };
  for (const k of Object.keys(by)) h[k] += by[k];
  return h;
};

const THERE = 2.72; // he stops
const OH = 3.46; // what is that over his head?
const TURNS = 3.86; // he swings back
const RIGHT = 5.36; // and is the right way up
const PUSH = 6.12;
const NAME = 6.66;
const LONG = 8.1;

// Where his middle is, seen from where it belongs: across, up, how near.
const way = flight([[0, -3, 1, -16], [0.36, -2.4, 1, -14.3], [0.75, -0.5, 0.75, -12], [1.05, 0.95, 0.62, -10], [1.35, 1.6, 0.68, -8.2], [1.7, 1.15, 0.78, -5.9], [2.05, 0.35, 0.56, -3.5], [2.4, -0.04, 0.04, -1.2], [THERE + 0.02, 0, 0, 0]]);
const grown = rail([[0, 0.02], [0.4, 0.84], [0.8, 1]], 0.16);
// How he hangs in the wind before it takes him: which way he faces, and how far he leans back.
const face = rail([[0, 0.6], [0.7, 0.5], [1.1, 0.2], [1.6, -0.2], [2.3, 0]], 0.2);
const lean = rail([[0, -0.3], [0.7, -0.3], [1.1, -0.16], [1.6, -0.1], [2.3, 0]], 0.2);
// How far he has turned over, clockwise. The gust takes him round one and a half times. Then he swings back the last half: first a
// little further the wrong way, then round, too far, not far enough, and there it is.
const over = rail([
  [0, 0.36], [0.66, 0.36], [0.88, 0.1], [1.12, -0.9], [1.42, -2.85], [1.75, -5], [2.08, -7.05], [2.36, -8.7], [2.56, -9.31], [2.74, -3 * HALF],
  [TURNS - 0.02, -3 * HALF], [TURNS + 0.24, -3 * HALF - 0.24], [TURNS + 0.5, -3 * HALF + 0.12], [TURNS + 0.92, -2.5 * HALF], [TURNS + 1.24, -2.1 * HALF],
  [TURNS + 1.56, -2 * HALF + 0.14], [TURNS + 1.82, -2 * HALF - 0.06], [TURNS + 2.04, -2 * HALF],
], 0.12);

const { size = 1 } = build;
const MIDDLE = 1.25 * size;
const GIRTH = (Math.max(...build.body.line.map((p) => p[0])) / 1.095) * size;

// It hangs back while he is on his way, and gives his arms room when he swings round. Then a little nearer for the one thing
// that is not right yet.
const zoom = rail([[0, 0.86], [1.9, 0.86], [2.9, 1], [3.7, 1.03], [TURNS + 0.9, 0.9], [RIGHT + 0.3, 1.02], [PUSH - 0.1, 1.12], [PUSH + 0.7, 1], [LONG, 1]], 0.4);
const high = rail([[0, 1.56], [1.9, 1.58], [2.45, 1.64], [3.0, 1.46], [3.9, 1.46], [TURNS + 0.95, 1.6], [RIGHT + 0.3, 1.38], [PUSH - 0.1, 1.5], [PUSH + 0.7, 1.32], [LONG, 1.32]], 0.4);

/**
 * An arm as the tail of a kite. It hangs towards the floor however he himself is turned, streams away from where he is going,
 * and flies out when he spins. turned: how far he is turned over; spin: how fast; stream: the angle the wind blows it to.
 */
const TAIL = { ...flatHands.wide, z: 0.18, az: 0.1, pz: 0.95, ex: 0.25, ey: 0, ez: -1, reach: 1, curl: 0.1, open: 1 }; // written over each time
const tail = (p, s, d, turned, spin, stream, late, much) => {
  if (much <= 0) return;
  const a = turned + stream;
  const fast = smooth(0, 1, Math.abs(spin) / 6);
  // Never so near him that a hand would hang there idle, with its thumb folded away.
  const far = d * Math.sin(a) - 0.5;
  const x = mix(0.5 + 0.5 * (far + Math.sqrt(far * far + 0.06)), 0.78, fast);
  const y = mix(-Math.cos(a), 0.62 * d * Math.sign(spin), fast);
  const l = 1 / Math.max(0.7, Math.hypot(x, y));
  const ox = x * l;
  const oy = y * l;
  // Spinning they are drawn in a little.
  const long = 0.88 - 0.32 * smooth(0, 1, Math.abs(spin) / 3.6);
  TAIL.x = 1.04 + 0.98 * ox * long;
  TAIL.y = 1.53 + oy * long;
  // The end of it comes after, and so it is bent: his elbow goes ahead the way he turns; and where nothing turns it is away from him and from
  // the floor, as in every arm that hangs. From one side to the other it goes round by his back, and never flips over.
  TAIL.ax = ox - late * oy;
  TAIL.ay = oy + late * ox;
  const ahead = -0.75 * d * Math.tanh(spin / 2.2);
  const [gx, gy] = [d * Math.sin(a), -Math.cos(a)]; // where the floor is
  const down = gx * ox + gy * oy;
  const [ux, uy] = [0.7 * (1 - ox * ox) - (gx - down * ox), -0.7 * ox * oy - (gy - down * oy)];
  TAIL.ex = mix(ux, 0.25 - oy * ahead, fast);
  TAIL.ey = mix(uy, ox * ahead, fast);
  TAIL.ez = -1 + 0.8 * Math.min(1, TAIL.ex ** 2 + TAIL.ey ** 2);
  TAIL.px = 0.3 * oy; // flat to you: a mitt with its thumb, and not the narrow side of it
  TAIL.py = -0.3 * ox;
  hold(p, s, TAIL, much);
};

// Done, and perfectly: both arms straight out, like somebody who has landed his jump.
const done = { ...moved("wide", {}), x: 1.6, y: 1.5, z: 0.14, ax: 1, ay: 0.1, az: 0.06, px: 0, py: 0.1, pz: 1, ex: 0.25, ey: -0.2, ez: -1, reach: 1 };
// A mitt beside his head, and then against it, to put it straight with; and one exact hand.
const beside = moved("cheeks", { x: 0.5, y: 0.14, z: -0.34, ax: -0.05, az: 0.3, px: -0.05, pz: 0.5, ey: 0.5 });
const push = moved("cheeks", { x: 0.03, y: 0.2, z: -0.34, ax: -0.45, ay: -0.16, az: 0.3, px: 0.1, py: -0.5, pz: 0.35, ey: 0.6, ez: -0.2, curl: -0.13 });
// Upright again he keeps his hands a little off him, open, as long as he is not sure of it.
const steady = moved("flap", { x: 0.06, y: 0.02, z: -0.1, ay: 0.1 });
const low = moved("wide", { x: 0.02, y: -0.44, z: -0.34, ax: -0.1, ay: -0.5, ey: 0.4, ez: -0.4 }); // out beside him, so that it never points at you
const exact = { ...moved("show", {}), x: 1.47, y: 1.5, z: 0.56, ax: 1, ay: 0.06, az: 0.1, px: 0, py: 0.82, pz: 0.56, ex: 0.25, ey: -0.3, ez: -0.95, curl: 0.02 };

const cues = [
  [0, (me) => { me.set("turn", 0.6); me.set("tilt", 0.36); me.set("pitch", -0.3); }],
  // Once round is where he was: from here on he calls it nought again.
  [2, (me) => me.body.shift("tilt", 2 * HALF)],
  [THERE + 0.02, (me) => me.ripple(0.5, null, 4.2, 0.4)],
  [PUSH + 0.03, (me) => { me.ripple(0.8, null, 2.6, 0.42); me.body.push("headSquash", 0.5); }],
];

export default {
  long: LONG,
  named: NAME + 0.06,
  // One change only, and at the worst moment: how proud he is of it.
  feelings: [[0, "calm"], [THERE + 0.04, "proud"], [TURNS - 0.06, "calm"]],
  blinks: [2.6, TURNS - 0.1, RIGHT + 0.02, NAME + 0.42],
  camera: (t) => ({ zoom: zoom(t), at: [0, high(t), 0] }),
  run(t, p, me) {
    once(cues, t, me);
    p.turn = face(t);
    p.pitch = lean(t);
    p.leanX = p.leanZ = 0;
    p.tilt = over(t) + (t >= 2 ? 2 * HALF : 0);

    // Whatever he does, he turns about his own middle.
    const { get, v, at } = me.body;
    const tilt = get("tilt");
    const turn = get("turn");
    const pitch = get("pitch");
    const x0 = way(t - 0.05)[0];
    const now = way(t);
    const X = now[0];
    const large = grown(t);
    const c = MIDDLE * large;
    const deep = Math.cos(tilt) * Math.sin(pitch);
    me.put({
      x: X - c * (Math.sin(tilt) * Math.cos(turn) + deep * Math.sin(turn)) - tilt * 0.75 * GIRTH,
      y: now[1] + c * (1 - Math.cos(tilt) * Math.cos(pitch)) - Math.abs(tilt) * 0.05 * GIRTH,
      z: now[2] - c * (deep * Math.cos(turn) - Math.sin(tilt) * Math.sin(turn)),
      size: large,
    });

    // His arms are his tails for as long as there is wind, or down is not down.
    const blown = Math.atan2((-0.5 * (X - x0)) / 0.05, 1);
    const air = 1 - ease((t - 2.2) / 0.55);
    const spin = v[at.tilt] * mix(0.3, 1, air);
    for (const s of SIDES) {
      const d = s === "L" ? -1 : 1;
      const wave = Math.sin(t * 8.2 - 0.9 * d);
      const after = Math.sin(t * 8.2 - 0.9 * d - 1.25);
      hold(p, s, "rest");
      tail(p, s, d, tilt, spin, blown + 0.26 * wave * air, 0.6 * after * air - 0.06 * spin * (1 - air), 1 - ease((t - RIGHT - 0.04) / 0.5));
      // There! And then, slowly, they sink again.
      hold(p, s, done, span(t, THERE - 0.06 + 0.02 * d, THERE + 0.18 + 0.02 * d, OH + 0.1, OH + 0.5));
    }

    p.yaw = 0.35 * p.turn * air;
    p.nod = 0.14 * air;
    p.gazeX = 0.75 * span(t, 0, 0.1, 0.92, 1);
    p.gazeY = 0;
    // It has got hold of him.
    const whoa = span(t, 1.0, 1.12, 2.3, 2.56);
    p.eyeH += 0.3 * whoa;
    p.eyeW += 0.12 * whoa;
    // Exactly right. He looks at you, and does not have to say it.
    const sure = span(t, THERE + 0.02, THERE + 0.16, OH - 0.06, OH);
    p.upper += 0.2 * sure;
    p.nod += 0.1 * sure;
    // What is that over his head? The floor. He looks at you again.
    const oh = span(t, OH - 0.02, OH + 0.08, TURNS + 0.06, TURNS + 0.24);
    p.gazeY += 0.95 * span(t, OH - 0.03, OH + 0.05, OH + 0.25, OH + 0.33);
    p.nod += 0.12 * span(t, OH, OH + 0.14, OH + 0.24, OH + 0.42);
    p.eyeH += 0.38 * oh;
    p.eyeW += 0.16 * oh;
    p.breathDeep *= 1 - smooth(2.5, 2.7, t) * (1 - smooth(TURNS + 0.04, TURNS + 0.3, t));

    // The right way up he is straight again, all but his head. He looks up at it. One push.
    p.roll = 0.19 * ease((t - TURNS - 0.7) / 0.5) * (1 - ease((t - PUSH + 0.02) / 0.13)) - 0.045 * bell(t - PUSH - 0.18, 0.07);
    p.gazeY += 0.75 * span(t, RIGHT + 0.3, RIGHT + 0.38, PUSH + 0.02, PUSH + 0.12);
    p.gazeX += 0.3 * span(t, RIGHT + 0.3, RIGHT + 0.38, PUSH + 0.02, PUSH + 0.12);
    hold(p, "L", steady, span(t, RIGHT - 0.3, RIGHT + 0.1, NAME - 0.3, NAME));
    hold(p, "R", steady, span(t, RIGHT - 0.24, RIGHT + 0.14, PUSH - 0.4, PUSH - 0.1));
    hold(p, "R", low, span(t, PUSH - 0.62, PUSH - 0.4, PUSH - 0.36, PUSH - 0.16));
    hold(p, "R", beside, span(t, PUSH - 0.46, PUSH - 0.14, PUSH + 0.24, PUSH + 0.52));
    hold(p, "R", push, span(t, PUSH - 0.1, PUSH, PUSH + 0.14, PUSH + 0.3));
    // Down again it goes by the outside.
    hold(p, "R", low, span(t, PUSH + 0.28, PUSH + 0.52, PUSH + 0.52, PUSH + 0.84));

    // And one exact hand to the name, as if nothing had happened.
    hold(p, "L", low, span(t, NAME - 0.34, NAME - 0.04, NAME, NAME + 0.22));
    hold(p, "L", exact, span(t, NAME - 0.08, NAME + 0.18, 7.36, 7.64));
    p.gazeX -= 0.9 * span(t, NAME - 0.36, NAME - 0.28, NAME + 0.28, NAME + 0.36);
    p.yaw -= 0.34 * span(t, NAME - 0.28, NAME, NAME + 0.3, NAME + 0.62);
    p.nod -= 0.15 * bell(t - 7.24, 0.1);
    p.upper += 0.1 * span(t, NAME - 0.02, NAME + 0.2, 7.3, 7.6);
  },
};
