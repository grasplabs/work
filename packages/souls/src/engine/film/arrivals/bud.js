// Bud sprouts. A glow in the floor, and two leaves that work their way out; they pull, they shiver, they give up. Then her
// head pops through like a cork. She comes up as far as her waist, and there it stops: that wide skirt will not go through.
// Hands on the floor, once, twice, and out she flies. Up there she looks down, and falls; and then she finds out what leaves are
// for: she comes down on them like the seed of a maple, round and round. The world does not stop when she does, so she takes
// hold of her head with both hands. A curtsy, and there is her name.
import { bell, span } from "../acts.js";
import { ease, mix, smooth } from "../math.js";
import { flatHands, hold } from "../poses.js";
import { once, rail, softly } from "./lines.js";

const moved = (name, by) => {
  const h = { ...flatHands[name] };
  for (const k of Object.keys(by)) h[k] += by[k];
  return h;
};
/** From 0 to 1 as something springy goes: `quick` swings a second; with `calm` at 1 it never swings past. */
const sprung = (t, quick, calm) => {
  if (t <= 0) return 0;
  const w = 6.2832 * quick;
  const d = w * calm;
  const f = w * Math.sqrt(1 - calm * calm);
  return 1 - Math.exp(-d * t) * (Math.cos(f * t) + (d / f) * Math.sin(f * t));
};

const LONG = 8;
const POP = 1.32; // her head comes through
const UP = 1.98; // and then her waist
const PULL = [2.36, 2.74]; // she pushes: once, and once more with everything she has
const OUT = 3.18;
const HIGH = 1.36; // that high she flies
const G = 12.4;
const STUCK = -0.62; // how deep she still is when her skirt holds her
const SPEED = Math.sqrt(2 * G * (HIGH - STUCK));
const TOP = OUT + SPEED / G;
const CAUGHT = TOP + 0.42; // her leaves take hold of the air
const DOWN = 5.3; // her foot is on the floor again
const HELD = 5.76; // and her head in her hands
const NAME = 6.12;

const climbs = softly((t) => -2.35 + 0.65 * ease(t / 0.45) + 0.09 * span(t, 0.62, 0.86, 0.95, 1.12) - 0.05 * span(t, 1.1, 1.25, 1.29, 1.36)
  + 0.68 * sprung(t - POP, 2, 0.62) + 0.4 * sprung(t - UP, 2.2, 0.66), OUT, 0.1);
const falls = rail([[TOP, HIGH], [TOP + 0.2, HIGH - 0.13], [CAUGHT, 0.88], [CAUGHT + 0.2, 0.74], [DOWN - 0.24, 0.11], [DOWN, 0]], 0.06);
const flies = softly((t) => (t > TOP ? falls(t) - STUCK : t > OUT ? SPEED * (t - OUT) - (G * (t - OUT) ** 2) / 2 : 0), LONG, 0.19);
// Her leaves: as long as they are, but for when they come out of the floor and when they carry her.
const leaves = rail([[0.18, 0], [0.56, 0.52], [0.9, 0.6], [1.12, 0.5], [1.34, 0.5], [1.74, 1], [TOP + 0.1, 1], [CAUGHT + 0.12, 1.24], [DOWN - 0.1, 1.2], [DOWN + 0.4, 1]], 0.1);

// Down at the floor with the leaves, back a little when she comes. While she works herself loose it makes room above her already:
// when she flies it is too late for that.
const zoom = rail([[0, 1.55], [1.02, 1.55], [1.9, 1.22], [2.4, 1.18], [TOP - 0.06, 0.84], [CAUGHT, 0.86], [DOWN + 0.2, 1], [NAME, 1], [6.9, 1.05], [LONG, 1]], 0.4);
const aim = rail([[0, 0.92], [1.02, 0.92], [1.9, 1.04], [2.4, 1.08], [TOP + 0.02, 2.02], [CAUGHT, 1.94], [DOWN + 0.1, 1.32], [NAME, 1.32], [6.9, 1.26], [LONG, 1.32]], 0.4);

const surprise = { L: moved("flap", { x: -0.2, y: 0.5, ay: 0.9 }), R: moved("flap", { x: -0.24, y: 0.36, ay: 0.7 }) };
// Flat on the floor on either side of her.
const push = { ...moved("loose", {}), x: 1.34, y: 1.12, z: 0.5, ax: 0.72, ay: -0.36, az: 0.42, px: 0, py: -1, pz: 0.12, ex: 0.8, ey: 1, ez: -0.3, open: 1, curl: 0.05 };
const trailing = moved("loose", { x: -0.04, y: -0.1, z: -0.1 });
const lost = { L: moved("up", { x: 0.14, y: -0.42 }), R: moved("up", { x: 0.1, y: -0.52 }) };
const blades = { L: moved("wide", { x: -0.12, y: 0.02, z: -0.3, ay: 0.12 }), R: moved("wide", { x: -0.12, y: -0.1, z: -0.3, ay: 0.02 }) };
const hers = { ...moved("cheeks", { x: 0.04, y: 0.06, z: 0.18 }), ax: -0.3, ay: 0.9, az: -0.1, px: -0.5, py: 0, pz: -0.85, ey: -0.9, ez: 0.1 };
// One hand takes her skirt by its side, the other shows you who she is.
const skirt = { ...moved("loose", {}), x: 1.44, y: 0.74, z: 0.4, ax: 0.5, ay: -0.8, az: 0.2, px: -0.5, py: -0.3, pz: -0.8, open: 0.5, curl: 0.5 };
const here = { ...moved("show", {}), x: 1.42, y: 1.56, z: 0.72, ax: 0.76, ay: 0.52, az: 0.3, px: -0.22, py: 0.76, pz: 0.6, ex: 0.7, ey: -1, ez: -0.1 };
const SIDES = ["L", "R"];

const cues = [
  [0, (me) => { me.set("open", 0); me.set("bend", -0.5); me.set("light", 0.94); me.set("aura", 0); }],
  [POP + 0.03, (me) => me.splash(0.5)],
  [OUT + 0.03, (me) => { me.splash(1.1); me.ripple(1, [0, 0.5, 0.4], 4.4, 0.4); }],
  [CAUGHT, (me) => me.ripple(1.2, [0, 1.9, 0], 3.2, 0.6)], // from her leaves down over all of her
  [DOWN, (me) => me.splash(0.45)],
];

export default {
  long: LONG,
  named: NAME + 0.3,
  // She stays green all the way: she turns so much already that a change of colour would only be patches. How warm it is up there is in
  // her light and in her face.
  feelings: [[0, "calm"]],
  blinks: [1.72, HELD + 0.12, 7.4],
  camera: (t) => ({ zoom: zoom(t), at: [0, aim(t), 0] }),
  run(t, p, me) {
    once(cues, t, me);

    // ---- out of the floor, in three goes
    const pull = span(t, 0.62, 0.86, 0.95, 1.12);
    const first = span(t, PULL[0], PULL[0] + 0.16, PULL[0] + 0.2, PULL[0] + 0.36);
    const second = span(t, PULL[1], PULL[1] + 0.26, OUT - 0.03, OUT + 0.12);
    const shiver = Math.sin(t * 58) * (0.8 * pull + 0.6 * first + 1.1 * span(t, PULL[1] + 0.06, PULL[1] + 0.26, OUT - 0.04, OUT + 0.02));
    const y = climbs(t) + flies(t);
    const spin = span(t, CAUGHT - 0.1, CAUGHT + 0.3, DOWN - 0.3, DOWN + 0.1);
    me.put({
      x: 0.009 * shiver + 0.17 * Math.sin((t - CAUGHT) * 4.4) * span(t, CAUGHT, CAUGHT + 0.5, DOWN - 0.5, DOWN),
      y,
      sunk: 1 - smooth(OUT + 0.2, OUT + 0.45, t),
      turn: 12.5664 * ease((t - TOP - 0.08) / (DOWN + 0.34 - TOP)),
      crown: leaves(t) + 0.02 * shiver,
    });
    const dawn = smooth(0, 1.6, t);
    p.aura *= ease((t + 0.04) / 0.5) * mix(0.6, 1, dawn) + 0.5 * span(t, CAUGHT - 0.1, CAUGHT + 0.2, DOWN, DOWN + 0.4);
    p.light *= mix(0.9, 1, dawn) + 0.13 * span(t, CAUGHT - 0.2, CAUGHT + 0.2, DOWN - 0.2, DOWN + 0.5);
    p.roll += 0.2 * Math.sin((t - 0.42) * 7.5) * span(t, 0.4, 0.54, 0.64, 0.84) + 0.26 * bell(t - POP - 0.3, 0.12) - 0.2 * bell(t - POP - 0.54, 0.12);
    p.nod += 0.26 * bell(t - POP - 0.1, 0.12) - 0.3 * bell(t - POP - 0.3, 0.13);
    p.squash += 0.08 * bell(t - POP - 0.1, 0.1);

    // ---- stuck: her head goes on, her skirt does not, and it draws her back
    const jerk = bell(t - UP - 0.25, 0.08);
    p.squash += 0.12 * bell(t - UP - 0.1, 0.08) - 0.1 * jerk + 0.19 * first - 0.11 * span(t, PULL[0] + 0.24, PULL[1] - 0.02, PULL[1], PULL[1] + 0.12) + 0.34 * second;
    p.nod += -0.16 * jerk + 0.16 * first + 0.24 * second;
    p.headUp += 0.04 * first + 0.08 * second;
    p.twist += 0.16 * span(t, PULL[0] - 0.06, PULL[0] + 0.14, PULL[0] + 0.2, PULL[1]) - 0.18 * second;
    p.leanX += 0.07 * first - 0.08 * second;
    p.roll += -0.1 * first + 0.12 * second;

    // ---- and out: long and thin through the hole, and then her skirt opens like an umbrella
    p.squash += 0.08 * bell(t - OUT - 0.18, 0.12) - 0.05 * bell(t - TOP - 0.08, 0.16) + 0.07 * bell(t - CAUGHT - 0.02, 0.12) - 0.03 * spin;
    p.wide += -0.26 * span(t, OUT - 0.04, OUT + 0.08, OUT + 0.16, OUT + 0.36) + 0.16 * span(t, CAUGHT - 0.1, CAUGHT + 0.2, DOWN - 0.1, DOWN + 0.2);
    p.nod += 0.16 * span(t, OUT + 0.02, OUT + 0.16, TOP - 0.24, TOP - 0.02);
    // And there she hangs. That is high.
    const oh = span(t, TOP - 0.16, TOP + 0.02, CAUGHT - 0.16, CAUGHT + 0.02);
    p.nod += -0.3 * oh + 0.1 * spin;
    p.leanZ += 0.06 * oh;
    // She leans into the turn, one side and the other.
    p.tilt += 0.1 * Math.sin((t - CAUGHT) * 4.4 + 1) * spin;

    // ---- down on her toes; and the world goes on turning, until she holds it
    p.squash -= 0.06 * bell(t - DOWN - 0.07, 0.09);
    const world = span(t, DOWN - 0.04, DOWN + 0.16, HELD - 0.14, HELD + 0.06);
    p.roll += 0.36 * Math.sin((t - DOWN) * 10.5) * world;
    p.nod += 0.2 * Math.cos((t - DOWN) * 10.5) * world;
    p.leanX += 0.09 * Math.sin((t - DOWN) * 10.5 - 0.9) * world;
    const held = span(t, HELD - 0.08, HELD + 0.06, HELD + 0.24, HELD + 0.4);
    p.squash -= 0.04 * held;
    p.headSquash -= 0.05 * held;

    // ---- a curtsy
    const curtsy = span(t, NAME + 0.02, NAME + 0.36, NAME + 0.66, NAME + 1.0);
    const give = span(t, NAME + 0.06, NAME + 0.42, 7.2, 7.65);
    p.squash -= 0.18 * curtsy;
    p.nod -= 0.26 * curtsy;
    p.leanZ += 0.1 * curtsy;
    p.roll += -0.16 * give;
    p.leanX += 0.05 * span(t, NAME - 0.12, NAME + 0.04, NAME + 0.06, NAME + 0.26) - 0.05 * give;
    p.turn -= 0.14 * give;
    p.yaw -= 0.24 * span(t, NAME - 0.02, NAME + 0.22, NAME + 0.4, NAME + 0.72);
    p.wide += 0.06 * curtsy;

    // ---- eyes: everything about them is said here, whatever she feels
    const awake = smooth(POP + 0.36, POP + 0.46, t);
    const effort = Math.max(span(t, PULL[0] - 0.04, PULL[0] + 0.05, PULL[0] + 0.24, PULL[0] + 0.33), span(t, PULL[1] - 0.04, PULL[1] + 0.05, OUT + 0.02, OUT + 0.1));
    const wow = Math.max(span(t, UP + 0.14, UP + 0.24, PULL[0] - 0.12, PULL[0] - 0.03), 1.3 * span(t, OUT + 0.08, OUT + 0.18, CAUGHT - 0.04, CAUGHT + 0.08));
    const joy = span(t, CAUGHT + 0.02, CAUGHT + 0.14, DOWN - 0.1, DOWN);
    const smile = span(t, NAME + 0.62, NAME + 0.74, 7.22, 7.38);
    const shut = Math.max(1 - awake, effort);
    p.open = mix(mix(1, 0.05, shut), 0.3, Math.max(joy, smile));
    p.bend = -0.5 * shut + 1.4 * Math.max(joy, smile);
    p.cheek = Math.max(joy, smile);
    p.glow += 0.25 * Math.max(joy, smile);
    p.heart += 0.7 * joy;
    p.eyeW = 1 + 0.2 * Math.max(joy, smile) + 0.1 * wow;
    p.eyeH = 1 + 0.26 * wow;
    p.odd = 0.3 * Math.sin((t - DOWN) * 10.5) * world;
    p.upper = 0.16 * world;
    p.slant = -0.3 * effort * awake;
    p.gazeX = 0.75 * span(t, 1.78, 1.86, 1.94, 2.02) - 0.6 * span(t, UP + 0.24, UP + 0.31, UP + 0.31, UP + 0.38) - 0.85 * span(t, NAME - 0.1, NAME - 0.02, NAME + 0.44, NAME + 0.52);
    p.gazeY = -0.9 * span(t, UP + 0.18, UP + 0.26, PULL[0] - 0.1, PULL[0] - 0.02) + 0.5 * span(t, PULL[0] + 0.3, PULL[0] + 0.36, PULL[1] - 0.08, PULL[1])
      + 0.5 * span(t, OUT + 0.08, OUT + 0.16, TOP - 0.2, TOP - 0.12) - 0.95 * span(t, TOP - 0.12, TOP - 0.03, CAUGHT - 0.1, CAUGHT);

    // ---- hands
    for (const s of SIDES) {
      const late = s === "L" ? 0 : 0.06;
      hold(p, s, "rest");
      hold(p, s, surprise[s], span(t, UP + 0.12 + late, UP + 0.28 + late, UP + 0.3, UP + 0.46));
      hold(p, s, push, span(t, UP + 0.26 + late, PULL[0] + late, OUT, OUT + 0.18));
      hold(p, s, trailing, span(t, OUT + 0.02, OUT + 0.2, TOP - 0.24, TOP));
      hold(p, s, lost[s], span(t, TOP - 0.18 + late, TOP + 0.14 + late, CAUGHT - 0.04, CAUGHT + 0.24));
      hold(p, s, blades[s], span(t, CAUGHT - 0.06 + late, CAUGHT + 0.24 + late, DOWN - 0.02 + late, DOWN + 0.36 + late));
      hold(p, s, hers, span(t, DOWN + 0.1 + late, DOWN + 0.4 + late, NAME + 0.36, NAME + 0.42)); // from there they open straight into the curtsy
    }
    hold(p, "R", skirt, span(t, NAME - 0.1, NAME + 0.32, 7.3, 7.66));
    hold(p, "L", here, span(t, NAME - 0.04, NAME + 0.36, 7.2, 7.6));
  },
};
