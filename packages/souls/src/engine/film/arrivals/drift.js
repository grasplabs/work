// Drift skips in over the floor like a flat stone, fast asleep. His body stops and his head travels on: it is a long neck.
// He looks back at where he came from and thinks nothing of it. But the thought is on its way: it has that whole neck to climb.
import { TAU, clamp, ease, mix, smooth } from "../math.js";
import { flatHands, hold } from "../poses.js";
import { builds } from "../souls/index.js";
import { once, rail, softly } from "./lines.js";

const { seat, head } = builds.drift;
const SEAT = seat[1]; // where his head lies when all of him is there
const DEEP = SEAT + head.h - 0.1 * (head.w + head.h + head.d); // where his body goes when it is drawn up into his head (shaders.js)
// Where the stone touches the floor: when, and where. Each time it loses height and speed, and it curves, as they do.
const TOUCH = [[0, -2.05, -13.5], [0.52, -1.65, -7.6], [1.12, -1.15, -2.9], [1.54, -0.42, -0.75]];
const STILL = 2.32; // his body stops, past his place
const PAST = [0.34, 0.3];
const SPIN = 2.25 * TAU;
const THOUGHT = 4.06; // off it goes, from his belly
const TAKE = 5.0; // and then it lands

const span = (t, a, b, c, d) => ease((t - a) / (b - a)) * (1 - ease((t - c) / (d - c)));
const bell = (t, at, w) => Math.exp(-(((t - at) / w) ** 2));
// How much of him is in his head, for his foot to stay on the floor while his head is `y` below its place.
const drawn = (y) => (1.6 - Math.sin(Math.asin(1 - 2 * clamp(y / DEEP)) / 3)) / 2.1;

// ------------------------------------------------------------ the way of the stone
const arcOf = (t) => (t < TOUCH[1][0] ? 0 : t < TOUCH[2][0] ? 1 : 2);
/** Straight from touch to touch; the last one is a long slide; and when his neck has swung out he comes home. */
const along = (k) => softly((t) => {
  if (t < TOUCH[3][0]) {
    const [a, b] = [TOUCH[arcOf(t)], TOUCH[arcOf(t) + 1]];
    return mix(a[k], b[k], (t - a[0]) / (b[0] - a[0]));
  }
  const s = clamp((t - TOUCH[3][0]) / (STILL - TOUCH[3][0]));
  return mix(mix(TOUCH[3][k], PAST[k - 1], 1 - (1 - s) ** (k + 1)), 0, ease((t - STILL - 0.26) / 1.15));
}, 3.8, 0.16);
const across = along(1);
const away = along(2);
// How high it is. A touch is not a point: he is pressed onto the floor and thrown up again, and that takes a moment.
const arc = softly((t) => {
  const i = arcOf(t);
  const [a, b] = [TOUCH[i][0], TOUCH[i + 1][0]];
  // He was thrown before we saw him: the first arc is only its second half.
  return t >= TOUCH[3][0] ? 0 : i ? 6.7 * (t - a) * (b - t) : 6.7 * ((b - 0.06) ** 2 - Math.max(0, t - 0.06) ** 2);
}, 2, 0.15);
const [ONE, TWO, THREE] = TOUCH.slice(1).map(([t]) => arc(t)); // so much of the floor it would miss, rounded like that
const high = (t) => arc(t) - ONE * bell(t, TOUCH[1][0], 0.1) - TWO * bell(t, TOUCH[2][0], 0.1) - THREE * bell(t, TOUCH[3][0], 0.07);
/** He comes up out of the stone while it slides, his foot on the floor. */
const rise = rail([[TOUCH[3][0] + 0.02, 0], [1.75, 0.3], [2.0, 0.76], [2.42, 1]], 0.12);

// It looks up in time, so that there is room for his neck; and comes a little nearer while the thought is on its way.
const zoom = rail([[0, 0.95], [1.9, 0.95], [3.0, 1], [3.6, 1.02], [TAKE - 0.16, 1.13], [TAKE + 0.36, 0.98], [6.4, 1]], 0.3);
const look = rail([[0, 1.32], [3.5, 1.32], [TAKE - 0.1, 1.56], [TAKE + 0.4, 1.48], [5.9, 1.46], [7.1, 1.32]], 0.3);

const swing = { ...flatHands.loose, x: 1.34, y: 0.86, ax: 0.5 };
const trail = { ...flatHands.loose, x: 1.2, y: 0.72, z: 0.05, ax: 0.35 };
const start = { ...flatHands.ready, x: 1.42, y: 1.62, z: 0.56, ax: 0.42, ay: 0.9 };
const round = { ...flatHands.loose, x: 1.26, y: 0.72, z: 0.72, ax: 0.1, az: 0.4 };
const itsMe = { ...flatHands.heart, x: 0.16, y: 1.2, z: 1.2, ax: -0.86, ay: 0.46 };
// Folded low on his belly, as somebody has them who has nothing to do with it.
const folded = { L: { ...flatHands.clasp, x: 0.2, y: 0.8, z: 1.14, ey: -0.7 }, R: { ...flatHands.over, x: 0.26, y: 0.86, z: 1.28, ey: -0.7 } };

const touches = (i) => (me) => {
  me.body.push("headSquash", -5.6 + i * 0.9);
  me.body.push("light", 7);
  me.ripple(1.5 - 0.25 * i, [0, SEAT, 0], 3.6, 0.3);
  me.splash(1.35 - 0.3 * i, [TOUCH[i][1], TOUCH[i][2]]); // the rings stay where he was
};
const cues = [
  [0, (me) => { me.set("open", 0); me.set("bend", -0.85); }],
  [TOUCH[1][0], touches(1)], [TOUCH[2][0], touches(2)], [TOUCH[3][0], touches(3)],
  [STILL, (me) => me.loose.push("bellyX", 0.9)],
  // But there it goes: from his belly, up his long neck, to his head.
  [THOUGHT, (me) => me.ripple(1.9, [0, 0.3, 0.75], 2.35, 0.3)],
  [TAKE + 0.02, (me) => { me.body.push("yaw", -3.2); me.body.push("squash", 0.4); }],
];

export default {
  long: 8,
  named: 6.75,
  feelings: [[0, "calm"], [TAKE + 0.03, "surprised", 0.5], [6.3, "calm"]], // it goes away again as his hands come down
  blinks: [4.58, 5.8, 7.55],
  camera: (t) => ({ zoom: zoom(t), at: [0, look(t), 0] }),
  run(t, p, me) {
    once(cues, t, me);
    hold(p, "L", "rest");
    hold(p, "R", "rest");

    // ---------------------------------------- a stone over water, turning, and asleep
    if (t < 4) {
      const size = Math.max(0.02, ease((t + 0.02) / 0.34));
      const up = rise(t);
      const low = SEAT * (1 - up); // how far his head still has to go
      me.put({
        x: across(t), y: high(t) - low * size, z: away(t), size,
        only: up <= 0 ? 1 : drawn(low) * (1 - ease((t - 1.86) / 0.76)),
        turn: -SPIN * clamp(1 - t / (STILL + 0.1)) ** 2,
      });
      p.nod += 0.2 * (1 - smooth(1.5, 1.9, t));
    }

    // ---------------------------------------- his body stops. His head goes on, and swings home, and past it, and home
    p.leanX -= 0.18 * span(t, 1.62, 1.9, 2.02, 2.32);
    p.leanX += 0.42 * span(t, 2.18, 2.54, 2.62, 3.2) - 0.25 * span(t, 3.04, 3.4, 3.46, 4.0) + 0.07 * span(t, 3.84, 4.14, 4.18, 4.64);
    p.headX += 0.17 * span(t, 2.28, 2.58, 2.64, 3.16) - 0.08 * span(t, 3.12, 3.46, 3.52, 4.04);
    p.headUp += 0.08 * span(t, 2.26, 2.54, 2.62, 3.09);
    p.roll += 0.48 * span(t, 2.38, 2.74, 2.82, 3.4) - 0.31 * span(t, 3.24, 3.6, 3.66, 4.2);
    p.squash += 0.05 * span(t, 2.16, 2.44, 2.54, 3.0);
    hold(p, "L", trail, span(t, 1.8, 2.1, 2.36, 2.86));
    hold(p, "R", trail, span(t, 1.8, 2.1, 2.24, 2.58) * 0.4);
    hold(p, "R", swing, span(t, 2.28, 2.62, 2.74, 3.49));
    hold(p, "L", swing, span(t, 3.06, 3.4, 3.46, 4.14) * 0.5);

    // ---------------------------------------- one eye, and then the other
    const awake = smooth(3.62, 3.85, t);
    p.open *= 0.62 * awake + 0.38 * smooth(TAKE + 0.02, TAKE + 0.1, t);
    p.bend -= 0.85 * (1 - smooth(3.57, 3.72, t));
    p.odd += 0.8 * span(t, 3.52, 3.62, 3.86, 4.02);
    p.upper += 0.16 * awake * (1 - smooth(TAKE, TAKE + 0.08, t));
    p.nod -= 0.12 * (1 - smooth(3.72, 4.06, t)) * smooth(2.7, 3.2, t);
    p.chest += 0.03 * span(t, 3.62, 4.06, 4.14, 4.56);

    // Where did he come from? He looks, and turns back to you, and has thought nothing at all.
    p.gazeX -= 0.95 * span(t, 4.06, 4.14, 4.44, 4.52);
    p.yaw -= 0.6 * span(t, 4.12, 4.36, 4.44, 4.72);
    p.roll -= 0.12 * span(t, 4.12, 4.38, 4.46, 4.76);

    // ---------------------------------------- did I just do that? His neck shoots up before his head goes round
    const dip = bell(t, TAKE - 0.06, 0.08);
    const jolt = span(t, TAKE, TAKE + 0.16, 5.84, 6.3);
    p.squash += 0.065 * jolt - 0.1 * dip - 0.07 * span(t, 6.08, 6.36, 6.42, 6.86);
    p.headUp += 0.06 * jolt + 0.09 * span(t, TAKE, TAKE + 0.14, TAKE + 0.24, TAKE + 0.6) - 0.05 * dip;
    p.gazeX -= span(t, TAKE + 0.02, TAKE + 0.09, 5.68, 5.76);
    p.yaw -= 0.86 * span(t, TAKE + 0.03, TAKE + 0.22, 5.72, 6.16);
    p.turn -= 0.24 * span(t, TAKE + 0.08, TAKE + 0.36, 5.76, 6.28);
    p.twist -= 0.14 * span(t, TAKE + 0.06, TAKE + 0.28, 5.74, 6.14);
    p.leanX += 0.12 * jolt;
    p.eyeH += 0.28 * span(t, TAKE + 0.02, TAKE + 0.12, 6.14, 6.4);
    p.eyeW += 0.12 * span(t, TAKE + 0.02, TAKE + 0.12, 6.14, 6.4);
    // Both hands fly up, and then one of them asks you: me?
    hold(p, "R", start, span(t, TAKE + 0.05, TAKE + 0.31, 5.66, 6.24));
    hold(p, "L", start, span(t, TAKE + 0.1, TAKE + 0.36, 5.36, 5.8));
    hold(p, "L", itsMe, span(t, 5.4, 5.82, 6.3, 6.74));
    p.roll -= 0.14 * span(t, 5.84, 6.1, 6.24, 6.54);

    // ---------------------------------------- nothing happened. His hands folded, his neck in a soft S, his eyes elsewhere
    const end = span(t, 6.3, 6.92, 7.42, 8);
    p.leanX += (0.27 + 0.045 * Math.sin((t - 6.5) * TAU * 0.85)) * end;
    p.headX -= 0.11 * end;
    p.roll -= 0.46 * span(t, 6.4, 7.0, 7.46, 8);
    p.nod += 0.07 * end;
    p.gazeX += 0.75 * span(t, 6.5, 6.58, 7.02, 7.1);
    p.gazeY += 0.75 * span(t, 6.5, 6.58, 7.02, 7.1);
    p.yaw += 0.2 * span(t, 6.54, 6.8, 7.04, 7.36);
    p.cheek += 0.55 * end;
    p.lower += 0.14 * end;
    p.upper += 0.1 * end;
    hold(p, "R", folded.R, span(t, 6.2, 6.74, 7.28, 7.62));
    hold(p, "L", folded.L, span(t, 6.32, 6.88, 7.38, 7.74));
    // Home they go round his belly, not through it.
    hold(p, "R", round, span(t, 7.28, 7.56, 7.58, 7.94));
    hold(p, "L", round, span(t, 7.38, 7.66, 7.68, 8.04));
  },
};
