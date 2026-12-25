// Somebody of white clay who is not anybody yet, and sleeps: his head has sunk on his chest, his hands lie in his lap, and he breathes slowly.
// He waits like that where one makes a Soul of his own (maker.js), and at the end of the first meeting.
import { flatHands, hold } from "./poses.js";
import { smooth } from "./math.js";

const lap = { ...flatHands.clasp, ax: -0.86, ay: -0.3, az: 0.3, px: 0, py: 0.86, pz: -0.4, ex: 1, ey: 0.1, ez: -0.1, reach: 1.02, open: 0.9, curl: 0.42 };
const LAP = { L: { ...lap, x: 0.34, y: 0.45, z: 1.0 }, R: { ...lap, x: 0.24, y: 0.58, z: 1.12 } };
const PACE = 3.9; // seconds from one breath to the next

/** p: his numbers. on: how fast asleep. t: seconds. side: over which shoulder his head hangs, -1 to 1. */
export function asleep(p, on, t, side = 1) {
  if (on < 0.002) return;
  // In, and out again more slowly, and a little rest.
  const u = (t / PACE) % 1, full = smooth(0, 0.38, u) - smooth(0.44, 0.9, u);
  hold(p, "L", LAP.L, on);
  hold(p, "R", LAP.R, on);
  p.open *= 1 - 0.97 * on;
  p.bend -= 0.9 * on;
  p.eyeW += 0.1 * on;
  p.glow -= 2 * on; // two lines pressed into the clay: white ones would be lost on white
  p.nod -= (0.34 - 0.07 * full) * on;
  p.roll += 0.24 * side * on;
  p.yaw += 0.1 * side * on;
  p.headUp -= (0.16 - 0.07 * full) * on;
  p.headX += 0.05 * side * on;
  p.headZ += 0.1 * on;
  p.leanX += 0.03 * side * on;
  p.leanZ += 0.05 * on;
  p.chest += (0.1 * full - 0.02) * on;
  p.squash += (0.026 * full - 0.05) * on;
  p.Llift += 0.05 * full * on;
  p.Rlift += 0.05 * full * on;
  p.breathDeep *= 1 - on; // he breathes here
}
