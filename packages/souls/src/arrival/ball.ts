// A head that can be a ball as well: how some Souls come in, before they stand up out of it.
// Adapted from Visi 0.2.0 (MIT, see LICENSE-visi.txt).
import { BALL } from "../drawing/head.ts";
import type { Numbers } from "../drawing/head.ts";
import { mix } from "../drawing/numbers.ts";

const { max, min } = Math;

/** Goes into the head's shader (head.ts), between what a head is and how it is found. */
export const ball = `
#define ROUND
#undef solid
mat3 spin;
// About an axis leaning a little off upright, so its colours wobble as it turns.
mat3 spinMatrix(float angle) {
  const vec3 a = vec3(0.2873, 0.9578, 0.0);
  float c = cos(angle), s = sin(angle), k = 1.0 - c;
  return mat3(
    c + a.x * a.x * k, a.y * a.x * k + a.z * s, a.z * a.x * k - a.y * s,
    a.x * a.y * k - a.z * s, c + a.y * a.y * k, a.z * a.y * k + a.x * s,
    a.x * a.z * k + a.y * s, a.y * a.z * k - a.x * s, c + a.z * a.z * k);
}
// How far its surface swells that way: slow rolling lobes.
float swell(vec3 dir) {
  float roll = sin(dot(dir, vec3(2.1, 1.3, -1.7)) + uRoll.x)
    + 0.7 * sin(dot(dir, vec3(-1.6, 2.4, 1.1)) * 1.6 - uRoll.y);
  return uBall.z * roll / 1.7;
}
float solid(vec3 p) {
  if (uBall.x <= 0.0) return sculpture(p);
  float head = headDistance(p);
  if (uCrown > 0.5 && uBall.x < 0.92) head = smin(head, crest(p) + uBall.x * 0.4, 0.013);
  vec3 s = spin * p;
  float r = length(s);
  return mix(head, r - BALL - swell(s / max(r, 1e-4)), uBall.x);
}

// How far a point is from the ball, its spikes included.
float ballGap(vec3 s, vec2 left, vec2 right, float clear, out vec4 near, out float tall) {
  float r = length(s);
  vec3 dir = s / max(r, 1e-4);
  float above = r - BALL - swell(dir);
  tall = 0.0;
  near = vec4(0.0);
  if (above >= uBall.w) return above;
  near = spikeNear(dir);
  float across = length(dir - near.xyz) * BALL;
  if (across >= 0.5 * FILL * uSpike.x * BALL) return above;
  float lift = 0.06 + 0.94 * max(waveLift(near.xyz, near.w, uWaveA), waveLift(near.xyz, near.w, uWaveB));
  // None over the eyes.
  if (near.z > 0.0) lift *= smoothstep(1.0, 1.7, min(length(near.xy * BALL - left), length(near.xy * BALL - right)) / clear);
  tall = uBall.w * lift;
  return spikeGap(across, above, tall);
}
// Where a ray meets the ball. Its spikes are too fine to be found by stepping on a distance: the ray is
// walked through the layer they stand in, three looks to a spike, and the crossing narrowed down.
// How solid it is there, how high up a spike, and how far that has risen. foot: the ball under it.
vec3 ballWalk(vec3 o, vec3 d, float edge, vec2 left, vec2 right, float clear, out vec3 foot) {
  foot = vec3(0.0);
  left *= uRoll.z;
  right *= uRoll.z;
  clear *= uRoll.z;
  float b = dot(o, d), c = dot(o, o);
  float outer = BALL + uBall.z + uBall.w + edge;
  float found = b * b - c + outer * outer;
  if (found <= 0.0) return vec3(0.0);
  float from = -b - sqrt(found);
  float to = -b + sqrt(found);
  // Once inside this, the ray is under the surface whatever the swell.
  float inner = BALL - uBall.z - 0.002;
  float under = b * b - c + inner * inner;
  if (under > 0.0) to = -b - sqrt(under);
  float miss = sqrt(max(c - b * b, 0.0));
  float pace = min(uSpike.x / 3.0 * BALL * BALL / max(miss, 1e-4), (to - from) / 5.0);
  pace = max(pace, (to - from) / 72.0);
  vec4 near;
  float tall;
  float t = from;
  float before = from;
  float nearest = 1.0;
  float nearestAt = from;
  bool hit = false;
  float risen = 0.0;
  for (int i = 0; i <= 72; i++) {
    t = min(from + pace * float(i), to);
    float gap = ballGap(o + d * t, left, right, clear, near, tall);
    if (gap < 0.0) { hit = true; break; }
    if (gap < nearest) { nearest = gap; nearestAt = t; }
    before = t;
    if (t >= to) break;
  }
  if (hit) {
    risen = tall / max(uBall.w, 1e-5);
    for (int i = 0; i < 6; i++) {
      float mid = 0.5 * (before + t);
      vec3 s = o + d * mid;
      float r = length(s);
      vec3 dir = s / max(r, 1e-4);
      if (spikeGap(length(dir - near.xyz) * BALL, r - BALL - swell(dir), tall) < 0.0) t = mid; else before = mid;
    }
  } else {
    // One that skims the ball between two looks is measured where it passes closest.
    if (-b > from && -b < to) {
      float gap = ballGap(o - d * b, left, right, clear, near, tall);
      if (gap < nearest) { nearest = gap; nearestAt = -b; }
    }
    t = nearestAt;
  }
  vec3 s = o + d * t;
  float r = length(s);
  vec3 dir = s / max(r, 1e-4);
  float ground = BALL + swell(dir);
  foot = dir * ground;
  return vec3(hit ? 1.0 : 1.0 - smoothstep(0.0, edge, nearest), clamp((r - ground) / max(uBall.w, 1e-4), 0.0, 1.0), risen);
}`;

/** From 0 at `a` to 1 at `b`, as the shaders ease. */
const smooth = (a: number, b: number, v: number): number => {
  const t = min(1, max(0, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
/** How high its spikes stand, and how much of it its eyes take, and how far off its middle. */
const SPIKES = 0.0047;
const EYES = 0.64 * BALL;
const RISE = 0.2 * BALL;

/** Has the numbers say that it is a ball, so far `amount`, `t` seconds after it came. */
export const asBall = (u: Numbers, amount: number, t: number): void => {
  const { 0: x, 1: y, 2: wide, 3: high } = u.uEye;
  const small = min(1, EYES / (x + wide), EYES / (RISE + high));
  u.ball = amount;
  u.uBall = [
    smooth(0.48, 0.9, amount),
    t * 2.2,
    BALL * (0.035 + 0.52 * amount * (1 - amount)),
    SPIKES * smooth(0.9, 1, amount),
  ];
  u.uRoll = [
    1.5 * t + 6 * amount,
    2.2 * t - 2,
    small,
    min(RISE, max(-RISE, y * small)) / small,
  ];
  u.uChin = mix(u.uChin, 1, smooth(0.56, 0.76, amount));
  u.uFur *= 1 - smooth(0, 0.25, amount);
};
