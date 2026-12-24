// Puff is full of air, and that is his whole story. A tiny cloud floats down and blows itself up. Three breaths and he is
// just right; he is pleased with that. And then he takes one more, that he should not have taken. Far too big, he looks down
// at himself, holds it, cannot hold it, and off he goes, all over the place, like a balloon that somebody let go. What is
// left of him drops flat on the floor. One good breath, and he is himself again; and then one last little puff slips out,
// and that is his name.
import { bell, span } from "../acts.js";
import { TAU, clamp, ease, mix, smooth } from "../math.js";
import { flatHands, hold } from "../poses.js";
import { flight, once, pressed, pressedHead, rail, softly } from "./lines.js";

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

// His build (souls/puff.js): the lowest point of his head, half its height, and the middle of its half measures.
const SEAT = 1.15;
const HALF = 0.35;
const ROUND = 0.4;
const MIDDLE = 0.86; // how high his middle is, at size 1
const ROCK = 0.8493; // tipping over, the engine lets him roll that far on his foot; in the air he must not

const LAND = 0.9;
const BREATHS = [0.98, 1.36, 1.72, 2.4, 2.59, 2.76]; // three good ones; and one more, in three gulps
const SWELL = [0.07, 0.22, 0.16, 0.23, 0.14, 0.12]; // how much larger each of them makes him
const RIGHT = 1.96; // so big he should have stayed
const TINY = 0.55;
const EMPTY = 0.6;
const LEAKS = [3.14, 3.34]; // it wants to get out
const GO = 3.52;
const STEPS = [0, 0.25, 0.43, 0.59, 0.74, 0.89, 1.04, 1.19, 1.34, 1.48]; // when he is where in his flight: a boat that size does not go off at once
const LIMP = GO + STEPS[9]; // no air left: he hangs there for a moment
const FALLS = LIMP + 0.1;
const FLAT = FALLS + 0.44;
const DOWN = FLAT + 0.1; // and there he lies
const FILL = FLAT + 0.5;
const PF = FILL + 0.52;
const LONG = 8.3;

// Like a feather: he hangs at the end of every swing, and comes down between two of them. [when, across, up]
const feather = flight([[0, 0.5, 2.62], [0.36, -0.36, 1.06], [0.64, 0.15, 0.26], [LAND, 0, 0]]);
/** How large he is, breath by breath. */
const swollen = softly((t) => {
  let size = TINY;
  for (let i = 0; i < 6; i++) size += SWELL[i] * sprung(t - BREATHS[i], 2.5, 0.42);
  return size;
}, GO, 0.12);
/** How high his head is, from the floor (0) to its place on top of him (1), when the first breath blows a body out of it. */
const blown = (t) => ease((t - BREATHS[0] + 0.02) / 0.4);
/** The other way round through a smoothstep: how much of him is drawn up into his head (shaders.js). */
const unstep = (y) => 0.5 - Math.sin(Math.asin(1 - 2 * clamp(y)) / 3);

// His flight: where his middle is, how far off, and which way his head points, with one whole turn in it. He draws back before it.
const UP = MIDDLE * swollen(GO) + 0.26;
const wild = flight([
  [0, UP, 0, 0], [0.1, UP - 0.16, 0.08, 0.06], [-0.6, 1.85, -0.5, -0.24], [-0.5, 2.25, -1.5, 0.14], [0.55, 2.3, -2.5, 1.02],
  [1.2, 1.74, -2.95, 2.08], [0.66, 1.2, -2.75, 3.15], [-0.48, 1.22, -1.95, 4.22], [-0.8, 1.75, -0.95, 5.28], [-0.14, 2.05, -0.25, 6.12],
].map((k, i) => [GO + STEPS[i], ...k]).concat([[FALLS + 0.06, 0.02, 2.08, -0.03, 6.42], [FLAT, 0, 2.08, 0, TAU]]));
/** And then he comes down as something empty does: not fast, and all at once. */
const drops = softly((t) => (t < FALLS ? 0 : Math.min(1, ((t - FALLS) / (FLAT - FALLS)) ** 1.9)), FLAT + 0.3, 0.14, LIMP - 0.2);
/** One good breath, and he is as large as he should be. */
const filled = softly((t) => mix(EMPTY, 1, sprung(t - FILL, 2.1, 0.6)), LONG, 0.12);
const left = rail([[GO, swollen(GO)], [GO + 0.3, 1.3], [GO + 0.85, 0.86], [LIMP - 0.1, 0.64], [FLAT, EMPTY]], 0.16);

// Close to the little one. It lets him grow until he hardly fits; only when he takes off does it step back. And it bends down to
// what is left of him.
const zoom = rail([[0, 1.18], [1.0, 1.18], [2.0, 1], [2.5, 0.86], [2.95, 0.76], [GO - 0.1, 0.75], [GO + 0.55, 0.64], [LIMP - 0.35, 0.65], [FLAT + 0.3, 1.0], [FILL + 0.1, 1.05], [PF + 0.5, 1], [LONG, 1]], 0.4);
const high = rail([[0, 1.18], [1.0, 1.18], [2.0, 1.32], [2.5, 1.62], [2.95, 1.96], [GO, 1.98], [GO + 0.55, 1.88], [LIMP - 0.35, 1.84], [FLAT + 0.3, 1.18], [FILL + 0.1, 1.14], [PF + 0.5, 1.32], [LONG, 1.32]], 0.4);

// Blown up, his arms stand off him and will not bend. On the floor there is nothing left in them.
const stiff = { L: moved("wide", { x: -0.12, y: -0.24, z: -0.1, ay: -0.1 }), R: moved("wide", { x: -0.16, y: -0.36, z: -0.1, ay: -0.2 }) };
const streams = { L: moved("up", { x: 0.2, y: -0.3, ax: 0.24 }), R: moved("up", { x: 0.28, y: -0.46, ax: 0.3 }) }; // falling, they are the last to know
const spilt = { L: moved("loose", { x: 0.46, y: -0.34, z: 0.1, ax: 0.5, ay: 0.2 }), R: moved("loose", { x: 0.38, y: -0.3, z: 0.24, ax: 0.42, ay: 0.2, az: 0.2 }) };
const oops = moved("mouth", { x: 0.02, y: -0.02, z: 0.06 });
const aside = moved("wide", { x: -0.38, y: -0.46, z: 0.1, ay: -0.7 }); // home it goes round him, not over his belly
const there = { ...moved("show", {}), x: 0.98, y: 1.6, z: 0.86, ax: 0.56, ay: 0.74, az: 0.3, px: -0.3, py: 0.55, pz: 0.78, ex: 0.7, ey: -1, ez: -0.1 };

const SIDES = ["L", "R"];
const cues = [
  [0, (me) => { me.set("open", 0); me.set("bend", -0.5); }],
  ...BREATHS.map((at, i) => [at + 0.05, (me) => me.ripple(0.3 + 0.07 * i, "belly", 4, 0.4)]),
  [DOWN, (me) => me.set("tilt", 0)], // once round is not round at all
  [FLAT - 0.02, (me) => { me.ripple(0.8, [0, 0.1, 0.8], 4.2, 0.5); me.splash(0.5); }],
  [FILL + 0.08, (me) => { me.ripple(0.9, "belly", 3.6, 0.5); me.loose.push("bellyY", 0.7); }],
  [PF, (me) => me.ripple(0.7, [-0.2, 1.3, 0.5], 4.4, 0.35)],
];

export default {
  long: LONG,
  named: PF + 0.05,
  // Stretched so far he goes pale. His colours come back with his last good breath.
  feelings: [[0, "calm"], [BREATHS[3] + 0.06, "surprised"], [FILL - 0.06, "calm"]],
  blinks: [0.92, 7.7],
  camera: (t) => ({ zoom: zoom(t), at: [0, high(t), 0] }),
  run(t, p, me) {
    once(cues, t, me);
    let gasp = 0; // drawing back for the next one
    let gulp = 0; // and its jolt through all of him
    for (let i = 0; i < 6; i++) {
      const long = i < 3 ? 0.13 : 0.06;
      gasp += (i < 3 ? 1 : 0.45) * bell(t - BREATHS[i] + 0.07, long);
      gulp += (i < 3 ? 1 : 0.6) * bell(t - BREATHS[i] - 0.14, 0.09);
    }
    const leak = 0.7 * (bell(t - LEAKS[0], 0.1) - bell(t - LEAKS[1], 0.1));
    const full = smooth(BREATHS[3], BREATHS[5] + 0.25, t) * (1 - smooth(GO + 0.1, GO + 1.2, t));
    const hold_ = span(t, BREATHS[5] + 0.08, BREATHS[5] + 0.3, GO - 0.04, GO + 0.12);
    const shake = Math.sin(t * 57) * hold_ * smooth(BREATHS[5] + 0.2, GO, t) * (1 - smooth(GO - 0.12, GO, t)); // still for a moment, and then he goes

    // ---- where he is
    if (t > GO && t < DOWN) {
      const [x, y, z, way] = wild(t);
      const s = left(t);
      const down = drops(t);
      // The air rattles as it comes out of him.
      const flap = Math.sin(t * 25) * ease((t - GO - 0.1) / 0.24) * (1 - ease((t - LIMP + 0.42) / 0.36));
      me.set("tilt", way);
      me.put({ x: x - MIDDLE * s * Math.sin(way) - ROCK * way, y: mix(y - MIDDLE * s * Math.cos(way), 0, down) - 0.0566 * way, z, size: s, only: 0, turn: 0.09 * flap });
    } else if (t <= GO) {
      const size = swollen(t);
      // As long as he is only a head it lies on the floor. Then his foot is there, and it is his head that goes up.
      const long = SEAT * pressed(me);
      const low = (1 - blown(t)) * long;
      const [across, up] = feather(t);
      const lifts = 0.26 * ease((t - BREATHS[4]) / (GO - 0.1 - BREATHS[4])) + 0.04 * Math.sin((t - GO) * 6) * span(t, BREATHS[5] + 0.08, BREATHS[5] + 0.3, GO - 0.34, GO); // full of air he comes off the floor
      me.put({
        x: across + 0.1 * leak + 0.012 * shake, y: up - low * size + lifts, z: 0, size: size - 0.035 * Math.abs(leak),
        only: (1.1 * (1 - ease((t - BREATHS[0] - 0.24) / 0.5)) + unstep(low / (long + HALF * pressedHead(me) - 0.3 * ROUND))) / 2.1, turn: 0.07 * leak,
      });
    } else me.put({ x: 0, y: 0, z: 0, size: filled(t), only: 0, turn: 0 });
    p.roll += 0.32 * Math.sin(t * 9.2 - 0.3) * (1 - ease((t - 0.36) / 0.44));

    // ---- breathing in: back and up with his head, and then it goes into him
    p.nod += 0.24 * gasp - 0.1 * gulp;
    p.leanZ -= 0.09 * gasp;
    p.squash += -0.025 * gasp + 0.045 * gulp;
    p.headSquash += 0.05 * gulp;
    // ---- just right: he shows himself, his chest out and his head to one side
    const right = span(t, RIGHT - 0.12, RIGHT + 0.12, RIGHT + 0.36, BREATHS[3] - 0.06);
    p.chest += 0.05 * right;
    p.nod += 0.1 * right;
    p.roll += 0.14 * right;
    p.leanX += 0.03 * right;

    // ---- and far too full
    p.chest = 0.26 * full + p.chest * (1 - full);
    p.squash = mix(p.squash, 1.06 + 0.02 * shake, full);
    p.wide += 0.05 * full;
    p.nod -= 0.24 * span(t, 2.88, 3.02, 3.12, 3.24);
    p.roll = mix(p.roll, 0.05 * Math.sin(t * 4.2) + 0.2 * leak + 0.03 * shake, full);
    p.leanZ = mix(p.leanZ, 0, full);
    p.tilt *= 1 - full;
    p.leanX = mix(p.leanX, 0.05 * leak, full);
    p.light *= 1 + 0.06 * full;
    p.aura *= 1 + 0.4 * full;

    // ---- and out it goes: he draws long
    const race = span(t, GO + 0.08, GO + 0.3, LIMP - 0.3, LIMP + 0.1);
    p.squash += -0.12 * bell(t - GO - 0.03, 0.08) + 0.2 * race;
    p.chest *= 1 - race;
    // ---- what is left
    const flat = span(t, FLAT - 0.12, FLAT + 0.04, FILL - 0.04, FILL + 0.12);
    p.squash = mix(p.squash, 0.66, flat);
    p.wide += 0.16 * flat;
    p.headUp -= 0.1 * flat;
    p.headSquash -= 0.12 * flat;
    p.nod = mix(p.nod, -0.08, flat);
    p.roll += 0.12 * span(t, FLAT + 0.1, FLAT + 0.3, FILL - 0.1, FILL + 0.1);

    // ---- one good breath
    const inhale = bell(t - FILL + 0.06, 0.09);
    const back = bell(t - FILL - 0.2, 0.1);
    p.nod += 0.2 * inhale - 0.08 * back;
    p.squash += 0.05 * back;
    p.chest += 0.1 * span(t, FILL, FILL + 0.24, FILL + 0.34, PF);

    // ---- pf
    const over = LONG - 0.68;
    const pf = bell(t - PF - 0.05, 0.08);
    const that = span(t, PF - 0.02, PF + 0.16, PF + 0.5, PF + 0.85);
    p.squash += -0.15 * pf + 0.05 * bell(t - PF - 0.22, 0.08);
    p.yaw += -0.42 * that;
    p.turn -= 0.1 * span(t, PF, PF + 0.2, over, over + 0.42);
    p.x += 0.07 * span(t, PF, PF + 0.16, PF + 0.3, PF + 0.8);
    p.leanX += 0.13 * pf;
    p.nod += 0.12 * pf;
    p.roll = mix(p.roll, -0.13, span(t, PF + 0.4, PF + 0.75, over, over + 0.42));
    p.cheek = Math.max(p.cheek, 0.8 * span(t, PF + 0.05, PF + 0.3, over, over + 0.42));

    // ---- eyes: everything about them is said here, whatever he feels
    const asleep = 1 - smooth(LAND + 0.02, LAND + 0.1, t);
    const peek = span(t, FLAT + 0.22, FLAT + 0.3, FILL - 0.1, FILL - 0.02);
    const wow = span(t, BREATHS[3] + 0.1, BREATHS[4] + 0.1, FALLS + 0.1, FALLS + 0.2) + 0.4 * peek;
    const gone = span(t, FLAT - 0.12, FLAT - 0.02, FLAT + 0.22, FLAT + 0.3);
    const smile = span(t, PF + 0.5, PF + 0.62, over, over + 0.14);
    const proud = Math.max(span(t, RIGHT, RIGHT + 0.1, RIGHT + 0.36, RIGHT + 0.44), span(t, FILL + 0.34, FILL + 0.44, PF - 0.08, PF - 0.02));
    const shut = Math.max(asleep, gone, 0.75 * Math.min(1, gasp) * (1 - full));
    p.open = mix(1, 0.05, shut);
    p.open = mix(p.open, 0.3, Math.max(smile, proud));
    p.bend = -0.5 * shut + 1.4 * Math.max(smile, proud);
    p.eyeW = 1 + 0.2 * Math.max(smile, proud) + 0.16 * wow;
    p.eyeH = 1 + 0.34 * wow - 0.2 * Math.abs(leak) + 0.25 * span(t, PF, PF + 0.06, PF + 0.4, PF + 0.5);
    p.upper = 0;
    p.lower = 0;
    p.slant = -0.2 * hold_;
    p.winkR = span(t, FLAT + 0.18, FLAT + 0.22, FLAT + 0.38, FLAT + 0.46); // one eye first: is it over?
    p.gazeX = 0.7 * span(t, RIGHT + 0.36, RIGHT + 0.42, BREATHS[3] - 0.08, BREATHS[3]) - 0.9 * span(t, PF + 0.06, PF + 0.12, PF + 0.46, PF + 0.54);
    p.gazeY = -0.5 * span(t, BREATHS[0] - 0.12, BREATHS[0] - 0.04, BREATHS[0], BREATHS[0] + 0.1) - 0.9 * span(t, 2.9, 2.96, 3.12, 3.18);

    // ---- hands
    for (const s of SIDES) {
      const late = s === "L" ? 0 : 0.08;
      hold(p, s, "rest");
      hold(p, s, "hips", span(t, BREATHS[2] + 0.06 + late, RIGHT + 0.08 + late, RIGHT + 0.42, BREATHS[3] + late));
      hold(p, s, stiff[s], span(t, BREATHS[3] + 0.04 + late, BREATHS[4] + 0.12 + late, GO + 0.04, GO + 0.34));
      hold(p, s, streams[s], span(t, FALLS - 0.06 + late, FALLS + 0.22 + late, FLAT - 0.04, FLAT + 0.16));
      hold(p, s, spilt[s], span(t, FLAT - 0.04 + late, FLAT + 0.26 + late, FILL, FILL + 0.5 + late));
    }
    hold(p, "R", oops, span(t, PF + 0.03, PF + 0.26, over - 0.06, over + 0.28));
    hold(p, "R", aside, span(t, over - 0.04, over + 0.26, over + 0.26, over + 0.62));
    hold(p, "L", there, span(t, PF + 0.2, PF + 0.5, over + 0.04, over + 0.38));
  },
};
