// He holds one more light over his open hand. With this picture the first screen ends (meet.js), and with the same one the making of a new Soul
// begins (making.js). So what both of them need stands here: the camera, where he is in the picture, how he holds it, and where it floats.
import { camera, clamp, drift } from "./math.js";
import { flatHands, hold } from "./poses.js";

const as = (name, by) => ({ ...flatHands[name], ...by });
/** His open hand under it, like a bowl that leans to you: from its edge a mitt is only a stick. In a narrow picture he holds it more to you than to the side. */
export const BOWL = as("show", { x: 1.6, y: 1.26, z: 0.96, ax: 0.9, ay: 0.3, az: 0.3, px: -0.12, py: 0.76, pz: 0.64, ex: 0.3, ey: -1, ez: -0.1, reach: 1.16, curl: 0.2 });
const NARROW = { ...BOWL, x: 1.26, z: 1.2, ax: 0.8, az: 0.5 };
const HOVER = 0.5; // so high over his palm it floats
/** It has no colour yet: a warm white. And so large it is (`sun` in sparks.js). */
export const PEARL = [255, 238, 222], ROUND = 0.1;

/** Where that is in the room. */
export function overHand(soul, to, high = HOVER) {
  const h = soul.out?.hands[1];
  if (!h) return to;
  for (let k = 0; k < 3; k++) to[k] = h.middle[k] + 0.05 * h.aim[k];
  to[1] += high;
  return to;
}
/** He looks at a place in the room, with his eyes and with his head. */
export function regard(p, soul, [x, y, z], much) {
  if (much <= 0 || !soul.out) return;
  const [hx, hy, hz] = soul.out.head, deep = Math.max(0.35, z - hz + 1.1), side = Math.atan2(x - hx, deep), up = Math.atan2(y - hy, Math.hypot(x - hx, deep));
  p.yaw += clamp(0.42 * side, -0.46, 0.46) * much;
  p.nod += clamp(0.5 * up, -0.4, 0.34) * much;
  p.gazeX += clamp(0.9 * side, -0.82, 0.82) * much;
  p.gazeY += clamp(1.15 * up, -0.95, 0.9) * much;
  p.twist += clamp(0.1 * side, -0.14, 0.14) * much;
}
const at_ = [0, 0, 0];
/** How he stands with it: much, how far he is there, 0 to 1. t: any time that goes on. looks: how much he looks at it, and not at you. */
export function offers(p, soul, much, t, { tall = false, looks = 1 } = {}) {
  if (much <= 0) return;
  hold(p, "R", tall ? NARROW : BOWL, much);
  // It breathes, and his hand goes with it.
  p.Ry += 0.035 * Math.sin(t * 1.5) * much;
  p.leanX += 0.05 * much;
  p.roll += 0.05 * much;
  p.squash += 0.012 * Math.sin(t * 1.5 - 0.4) * much;
  regard(p, soul, overHand(soul, at_), 0.9 * much * looks);
}

/**
 * The picture itself, in a window of that shape: he stands left of the middle in its upper half, and the light is a little right of it. at: where his feet
 * are in the room: he stays where he is, and the camera goes. shot: for the camera below.
 */
export function handover(aspect) {
  const tall = aspect < 0.8, high = Math.max(7, 3.8 / aspect), floor = 0.53;
  return { tall, at: [0, 0, 0], shot: { x: tall ? 0.2 : 1.3, z: 0, top: floor - HEAD / high, high: Math.log(high), far: Math.log(11.5), tilt: 0.07 } };
}

/** So high up the camera looks at him: where his head is in the picture is what it is told (`top`, from 0 to 1 down), so that he stays in it on every way. */
export const HEAD = 2.2;
/**
 * The camera. It is told what is to be seen and goes there by itself: never at once, and never faster than it can.
 * shot: { x, z: the middle of it, top, high: how many units it is high and far: from how far away, both as logarithms, tilt }.
 */
export function createLens(first = null) {
  const shot = { x: 0, z: 0, top: 0.4, high: 0, far: 1, tilt: 0, ...first }, soft = { ...shot };
  const speed = Object.fromEntries(Object.keys(shot).map((k) => [k, 0]));
  let settled = Boolean(first);
  const lens = {
    shot, soft, speed, cam: null,
    /** quick: how fast it gets there. t: a time that goes on, for its breath: it is held by a hand and not by a rail. */
    go(to, dt, aspect, quick = 3.1, t = 0) {
      for (const k in to) {
        if (!settled) { shot[k] = soft[k] = to[k]; speed[k] = 0; continue; }
        soft[k] += (to[k] - soft[k]) * (1 - Math.exp(-dt * quick * 1.6));
        speed[k] += (quick * quick * (soft[k] - shot[k]) - 2 * quick * speed[k]) * dt;
        shot[k] += speed[k] * dt;
      }
      settled = true;
      return lens.look(aspect, t, 1);
    },
    /** There at once: for a way that somebody else has worked out. breath: how much it still moves by itself. */
    put(to, aspect, t = 0, breath = 1) {
      for (const k in to) { shot[k] = soft[k] = to[k]; speed[k] = 0; }
      settled = true;
      return lens.look(aspect, t, breath);
    },
    look(aspect, t, breath) {
      const high = Math.exp(shot.high), far = Math.exp(shot.far), sways = 0.0045 * high * breath;
      const at = [shot.x + sways * drift(t * 0.5, 3), HEAD + (shot.top - 0.5) * high + sways * drift(t * 0.43, 8), shot.z];
      const eye = [at[0] + 0.6 * sways * drift(t * 0.37, 5), at[1] + far * Math.sin(shot.tilt), at[2] + far * Math.cos(shot.tilt)];
      lens.cam = camera(eye, at, 2 * Math.atan(high / 2 / far), aspect);
      lens.cam.high = high;
      return lens.cam;
    },
  };
  return lens;
}
