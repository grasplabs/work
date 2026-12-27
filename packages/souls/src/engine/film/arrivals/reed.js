// Reed shoots up out of the floor, past his own height, and has to lose the whip of it before he can bow.
// He tries too soon and goes over like a felled tree. The second time it is exact.
import { TAU, clamp, ease, mix, smooth } from "../math.js";
import { flatHands, hold } from "../poses.js";
import { builds } from "../souls/index.js";
import { once, rail, softly } from "./lines.js";

// How far down he has to be, whatever his measures are (souls/reed.js).
const { seat, head, size = 1 } = builds.reed;
const CROWN = (seat[1] + 2 * head.h + head.point) * size;
const EYES = (seat[1] + head.h * (1 + Math.sin(builds.reed.eyes.y))) * size;
const PEEK = 0.17 - EYES; // his crown and his eyes are out of the floor
const UNDER = -0.14 - CROWN; // all of him is under it, and his light lies on it
const DUCK = 1.3;
const SHOOT = 1.6; // he goes
const RISE = 0.74; // and is at his highest this much later
const APEX = 0.38; // that far off the floor
const DROP = 2.5; // he has noticed, and falls
const LAND = DROP + Math.sqrt((2 * APEX) / 13.4);
const FELL = 4.18; // the first bow goes wrong
const BOW = 5.56; // the good one
const LONG = 7.95;

const span = (t, a, b, c, d) => ease((t - a) / (b - a)) * (1 - ease((t - c) / (d - c)));
const bell = (t, at, w) => Math.exp(-(((t - at) / w) ** 2));
/** A hand goes somewhere, and is let go: how it comes home is his own affair (soul.js). */
const until = (t, a, b, c) => (t < c ? ease((t - a) / (b - a)) : 0);
/** Thrown: off in a moment, and slower and slower after that. */
const thrown = (u) => 1 - (1 - u) ** 4 * (1 + 4 * u);

/** How high his foot is: his crown looks out, he ducks, he shoots up, hangs there, and comes down. */
const height = softly((t) => {
  if (t > DROP) return Math.max(0, APEX - 6.7 * (t - DROP) ** 2);
  if (t > SHOOT) return mix(UNDER, APEX, thrown(clamp((t - SHOOT) / RISE)));
  const tall = 0.1 * span(t, 1.02, 1.2, 1.24, 1.34);
  // First only his light, that comes up from far below.
  const comes = mix(mix(UNDER - 0.7, UNDER, ease(t / 0.3)), PEEK, ease((t - 0.16) / 0.48));
  return mix(comes + tall, UNDER, ease((t - DUCK) / 0.24));
}, LAND + 0.2, 0.05);

// Close to the floor at first; it has made room before he needs it.
const zoom = rail([[0, 1.52], [0.34, 1.52], [SHOOT + 0.14, 0.86], [2.9, 0.86], [4.1, 1], [LONG, 1]], 0.4);
const high = rail([[0, 0.72], [0.34, 0.72], [SHOOT + 0.14, 1.68], [2.9, 1.66], [4.1, 1.32], [LONG, 1.32]], 0.4);

const fright = { ...flatHands.ready, x: 1.2, y: 1.5, z: 0.6, ax: 0.3 };
const falling = { ...flatHands.up, x: 1.2, y: 2.2 };
const slam = { ...flatHands.loose, x: 1.34, y: 0.62, ax: 0.3 };
const balance = { ...flatHands.flap, x: 1.42, y: 1.2, ay: -0.15 };
// Going over: one arm up, as far away from the floor as it can, the other out in front of him.
const save = { ...flatHands.up, x: 1.32, y: 2.2, z: 0.2, ax: 0.3, reach: 1.2 };
const low = { ...flatHands.wide, x: 1.42, y: 1.5, z: 0.1, ay: 0.34, ex: 1, ey: -0.35, ez: -0.4, reach: 1.3 };
// His hand high on his heart, his elbow down; and the other one behind his back, as it should be.
const heart = { ...flatHands.heart, x: 0.3, y: 1.36, ax: -0.72, ay: 0.66, ex: 0.4, ey: -1, ez: 0, reach: 1.05 };
const behind = { ...flatHands.back, x: 0.5, y: 0.9, z: -0.9 };

const cues = [
  [0, (me) => { me.set("open", 0); me.set("aura", 0); }],
  [0.36, (me) => me.splash(0.4)],
  [DUCK + 0.14, (me) => me.splash(0.3)],
  [SHOOT + 0.08, (me) => { me.ripple(1, [0, 0, 0], 7, 0.5); me.splash(1.2); }],
  // The whip runs from his foot to his head, each part later than the one below it.
  [LAND, (me) => { me.thud(0.6); me.body.push("leanX", 2.4); me.body.push("tilt", 0.5); }],
  [BOW + 1.12, (me) => me.ripple(1.3, null, 2.6, 0.45)],
];

export default {
  long: LONG,
  named: BOW + 0.62, // down in his bow
  feelings: [[0, "calm"]], // he stays himself: it is the first time you see him
  blinks: [0.76, LAND - 0.03, 3.36, FELL + 0.94, 7.5],
  camera: (t) => ({ zoom: zoom(t), at: [0, high(t), 0] }),
  run(t, p, me) {
    once(cues, t, me);
    hold(p, "L", "rest");
    hold(p, "R", "rest");

    // ---------------------------------------- his crown comes up out of the floor. He looks round, looks up, and ducks
    if (t < LAND + 0.2) {
      const y = height(t);
      const gather = ease((t - DUCK - 0.12) / (SHOOT - DUCK - 0.12)) * (1 - ease((t - SHOOT) / 0.16));
      me.put({ x: 0.012 * gather * Math.sin(t * 64), y, sunk: t < DROP ? 1 - smooth(0, 0.3, y) : 0 });

      p.open *= smooth(0.46, 0.58, t) * (1 - smooth(DUCK + 0.02, DUCK + 0.12, t) * (1 - smooth(SHOOT + 0.16, SHOOT + 0.28, t)));
      p.gazeX += 0.9 * span(t, 0.56, 0.63, 0.74, 0.81) - 0.95 * span(t, 0.8, 0.87, 0.96, 1.02);
      p.yaw += 0.6 * span(t, 0.6, 0.76, 0.78, 0.92) - 0.6 * span(t, 0.84, 0.97, 0.99, 1.12);
      // How high would that be?
      p.gazeY += span(t, 1.05, 1.12, DUCK - 0.02, DUCK + 0.04);
      p.nod += 0.5 * span(t, 1.06, 1.22, DUCK - 0.04, DUCK + 0.08);
      // The light on the floor comes before him, and gathers before he goes.
      p.aura *= ease((t + 0.02) / 0.42) + 7 * gather;
      p.light += 0.5 * gather;
    }
    p.squash += 0.09 * span(t, SHOOT, SHOOT + 0.24, SHOOT + 0.34, SHOOT + 0.76) + 0.06 * span(t, DROP, LAND, LAND, LAND + 0.08);

    // ---------------------------------------- so high? His arms are still going up when he has long stopped
    const high_ = span(t, SHOOT + 0.28, SHOOT + 0.42, LAND + 0.2, LAND + 0.6);
    p.eyeH += 0.4 * high_;
    p.eyeW += 0.16 * high_;
    p.gazeY -= 1.1 * span(t, 2.1, 2.17, 2.36, 2.42);
    p.nod -= 0.34 * span(t, 2.08, 2.26, 2.32, 2.48);
    hold(p, "L", fright, span(t, 1.86, 2.14, 2.42, 2.62));
    hold(p, "R", fright, span(t, 1.92, 2.2, 2.45, 2.65));
    hold(p, "L", falling, span(t, DROP - 0.06, DROP + 0.14, LAND - 0.02, LAND + 0.18));
    hold(p, "R", falling, span(t, DROP - 0.03, DROP + 0.17, LAND + 0.02, LAND + 0.22));

    // ---------------------------------------- the whip
    p.squash -= 0.02 * bell(t, LAND + 0.08, 0.085); // the rest of it his own weight does (soul.js)
    const x = t - LAND;
    if (x > 0 && x < 2) {
      const w = x * TAU * 1.36;
      const much = Math.exp(-0.85 * x) * ease(x / 0.16) * (1 - ease((x - 1.2) / 0.7));
      // An S that goes before the bend: it is what makes a wave of it.
      me.loose.push("swayX", 0.2 * much * Math.sin(w - 0.4));
      p.tilt += 0.045 * much * Math.sin(w);
      p.leanX += 0.56 * much * Math.sin(w - 0.6);
      p.twist += 0.14 * much * Math.sin(w - 1.1);
      p.headX += 0.06 * much * Math.sin(w - 1.8);
      p.roll += 0.62 * much * Math.sin(w - 2.5);
      p.gazeX += 0.5 * much * Math.sin(w - 0.2);
      hold(p, "L", slam, span(x, 0, 0.18, 0.2, 0.42));
      hold(p, "R", slam, span(x, 0.04, 0.22, 0.24, 0.46));
      const out = ease((x - 0.18) / 0.32);
      const back = 1 - ease((x - 0.66) / 0.34);
      hold(p, "L", balance, out * (1 - ease((x - 0.86) / 0.4)));
      hold(p, "R", balance, out * 0.94 * back);
      p.Ly += 0.8 * much * Math.sin(w - 1.3) * out * (1 - ease((x - 0.8) / 0.4));
      p.Ry -= 0.8 * much * Math.sin(w - 1.8) * out * back;
    }

    // ---------------------------------------- a bow, too soon: he is not still yet, and over he goes, as stiff as a tree
    const bows = span(t, FELL - 0.44, FELL - 0.06, FELL + 0.04, FELL + 0.3);
    p.turn -= 0.66 * span(t, FELL - 0.6, FELL - 0.14, FELL + 0.42, FELL + 0.96);
    hold(p, "R", heart, span(t, FELL - 0.66, FELL - 0.3, FELL + 0.02, FELL + 0.22));
    p.leanZ += 0.46 * bows - 0.12 * span(t, FELL + 0.06, FELL + 0.34, FELL + 0.56, FELL + 0.96);
    p.nod += -0.34 * span(t, FELL - 0.5, FELL - 0.14, FELL, FELL + 0.18) + 0.22 * span(t, FELL + 0.08, FELL + 0.34, FELL + 0.5, FELL + 0.9);
    p.open *= 1 - 0.95 * span(t, FELL - 0.42, FELL - 0.28, FELL, FELL + 0.07);
    // It takes a moment before he goes, he hangs there for another, and he swings a little too far on his way back.
    const over = span(t, FELL + 0.02, FELL + 0.46, FELL + 0.54, FELL + 1.0);
    p.pitch += 0.42 * over - 0.07 * bell(t, FELL + 1.08, 0.12);
    p.tilt -= 0.24 * over;
    p.roll += 0.42 * span(t, FELL + 0.16, FELL + 0.46, FELL + 0.58, FELL + 1.02);
    hold(p, "R", save, span(t, FELL + 0.06, FELL + 0.36, FELL + 0.6, FELL + 0.86));
    hold(p, "R", balance, span(t, FELL + 0.6, FELL + 0.86, FELL + 0.9, FELL + 1.24)); // and home by the outside
    hold(p, "L", low, until(t, FELL + 0.11, FELL + 0.42, FELL + 0.72));
    // Both arms row for as long as it is undecided.
    const rows = Math.sin((t - FELL) * 17) * span(t, FELL + 0.24, FELL + 0.4, FELL + 0.56, FELL + 0.72);
    p.Ry += 0.3 * rows;
    p.Ly -= 0.34 * rows;
    const help = span(t, FELL + 0.06, FELL + 0.14, FELL + 0.6, FELL + 0.86);
    p.eyeH += 0.44 * help;
    p.eyeW += 0.18 * help;
    p.gazeX -= 0.5 * span(t, FELL + 0.08, FELL + 0.14, FELL + 0.5, FELL + 0.6);
    p.gazeY -= 0.5 * span(t, FELL + 0.08, FELL + 0.14, FELL + 0.5, FELL + 0.6);

    // Is it still? He looks down along himself, breathes in, and only then begins.
    p.gazeX -= 0.55 * span(t, BOW - 0.42, BOW - 0.36, BOW - 0.17, BOW - 0.11);
    p.gazeY -= 0.85 * span(t, BOW - 0.42, BOW - 0.36, BOW - 0.17, BOW - 0.11);
    p.nod -= 0.1 * span(t, BOW - 0.4, BOW - 0.28, BOW - 0.19, BOW - 0.05);
    p.chest += 0.035 * span(t, BOW - 0.42, BOW - 0.04, BOW + 0.02, BOW + 0.42);
    p.squash += 0.03 * span(t, BOW - 0.42, BOW - 0.04, BOW, BOW + 0.32);

    // ---------------------------------------- and now exactly: a quarter turn, one hand on his heart, one behind his back
    const deep = span(t, BOW + 0.08, BOW + 0.62, BOW + 0.88, BOW + 1.46);
    p.turn -= 0.8 * span(t, BOW - 0.12, BOW + 0.42, BOW + 1.0, BOW + 1.62);
    hold(p, "R", heart, until(t, BOW - 0.2, BOW + 0.26, BOW + 1.3));
    hold(p, "L", behind, until(t, BOW - 0.1, BOW + 0.36, BOW + 1.44));
    p.leanZ += 1.04 * deep - 0.09 * span(t, BOW - 0.16, BOW + 0.05, BOW + 0.07, BOW + 0.26);
    p.nod += 0.07 * span(t, BOW - 0.16, BOW + 0.03, BOW + 0.05, BOW + 0.22) - 0.36 * span(t, BOW + 0.03, BOW + 0.52, BOW + 0.94, BOW + 1.54);
    p.yaw += 0.14 * deep;
    p.open *= 1 - 0.96 * span(t, BOW + 0.12, BOW + 0.36, BOW + 0.96, BOW + 1.2);

    // Straight as a line, his chin up, and his head one degree to the side.
    const end = span(t, BOW + 1.24, BOW + 1.68, LONG - 0.32, LONG);
    p.squash += 0.035 * end;
    p.chest += 0.03 * end;
    p.nod += 0.1 * end;
    p.roll += 0.08 * end;
    p.cheek += 0.5 * end;
    p.lower += 0.18 * end;
    p.light += 0.12 * end;
  },
};
