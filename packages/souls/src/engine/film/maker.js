// Somebody makes a Soul of his own. He begins white, as clay does, and sleeps. A colour comes flying as a drop, falls on his head and runs
// down over him, and that makes somebody of him. For another head he jumps, curls up in the air, lands as a ball, and up springs the next.
// People click fast. So nothing here is a film that has to be seen to its end: how far he is a ball, and how far he has become the next
// one, are numbers that can turn round at any moment, and whatever he does with his hands gives way to the next thing.
import { bell, span } from "./acts.js";
import { asleep } from "./asleep.js";
import { TAU, clamp, drift, ease, mix, smooth } from "./math.js";
import { flatHands, hold, still } from "./poses.js";
import { addBuild, builds } from "./shapes.js";
import { createSoul } from "./soul.js";

const as = (name, by) => ({ ...flatHands[name], ...by });
const SIDES = ["L", "R"];
const KEYS = Object.keys(still);
/** Eyes that smile. */
function glad(p, on) {
  p.open = mix(p.open, 0.34, on);
  p.bend = mix(p.bend, 1.4, on);
  p.eyeW += 0.18 * on;
  p.cheek = mix(p.cheek, 0.9, on);
  p.slant *= 1 - on;
}

// ------------------------------------------------------------ the ball
const ROUND = 0.8; // half as wide as that
const circle = Array.from({ length: 15 }, (_, i) => {
  const a = (i / 14) * Math.PI;
  return [Math.sin(a) * ROUND, (1 - Math.cos(a)) * ROUND * 0.96];
});
/** The name of a ball in the colours of `like`: a body with nothing on it. His head is in it, and what kind of head cannot be seen. */
export function ballOf(like, add = addBuild) {
  const key = `${like}, ball`;
  if (builds[key]) return key;
  const { lights, headLights, two } = builds[like];
  // Each light hangs in the ball where it hangs in Cairn: light above on the right, deep below on the left.
  const hung = (list) => list.map((l, i) => {
    const [x, y, z] = builds.cairn.lights[i];
    return [(x / 1.095) * ROUND * 1.1, (y / 2.2) * 2 * ROUND, z * ROUND, ...l.slice(3)];
  });
  add(key, {
    name: "Ball", size: 1, nature: builds.peach.nature,
    body: { line: circle, depth: 1, belly: 0, bellyAt: 0.5 },
    head: { w: 0.36, h: 0.33, d: 0.35, top: 2.2, bottom: 2.2, side: 2.2, cheeks: 0 },
    seat: [0, 1.3, 0.04],
    arms: { ...builds.peach.arms, shoulder: [0.5, 1.02, 0.02] },
    eyes: { size: 1, apart: 0.48, y: 0 },
    lights: hung(lights), headLights,
    ...(two && { two: { ...two, lights: hung(two.lights) } }),
  });
  return key;
}

// ------------------------------------------------------------ what he does with his hands
/** Before his eyes, to be looked at. */
const seen = as("ready", { x: 0.78, y: 1.42, z: 1.22, ax: -0.12, ay: 0.94, az: 0.2, px: -0.2, py: 0.06, pz: -1, ex: 1, ey: -0.7, ez: 0, reach: 1.1, open: 1, curl: 0.12 });
/** On his head, wherever that is: what is that there? */
const onTop = as("nape", { x: 0.5, y: 2.34, z: 0.5, ax: -0.86, ay: 0.3, az: -0.1, px: -0.4, py: -0.86, pz: -0.2, ex: 1, ey: -0.1, ez: 0.1, reach: 1.4, open: 1, curl: 0.34, lift: 0.1, head: 1 });
const lifted = { ...onTop, x: 0.62, y: 2.52, ay: 0.55 };
const thumb = as("flex", { x: 1.34, y: 1.46, z: 0.92, ax: -0.78, ay: 0.06, az: 0.5, px: -0.5, py: -0.04, pz: -0.84, ex: 1, ey: -0.95, ez: 0, reach: 1.1, curl: 2.5 });

/** The first colour of his life: he opens his eyes. Where did that come from? And look at me! */
const wakes = {
  long: 2.5,
  cues: [[0.72, (me) => me.blink()], [1.72, (me) => me.hop(1.9)]],
  run(u, p) {
    const up = span(u, 0.1, 0.24, 0.5, 0.62), wide = span(u, 0.06, 0.22, 0.66, 0.84);
    p.gazeY += 0.95 * up;
    p.nod += 0.16 * up;
    p.eyeH += 0.36 * wide;
    p.eyeW += 0.1 * wide;
    // One hand, and the other: all of this is he.
    const one = span(u, 0.62, 0.72, 1.04, 1.12), two = span(u, 1.06, 1.16, 1.5, 1.6);
    hold(p, "L", seen, span(u, 0.4, 0.78, 1.36, 1.84));
    hold(p, "R", seen, span(u, 0.74, 1.12, 1.5, 1.98));
    p.gazeX += 0.7 * (two - one);
    p.gazeY -= 0.6 * (one + two);
    p.yaw += -0.24 * span(u, 0.64, 0.86, 1.02, 1.24) + 0.24 * span(u, 1.08, 1.3, 1.46, 1.7);
    p.nod -= 0.12 * span(u, 0.62, 0.84, 1.48, 1.7);
    glad(p, span(u, 1.56, 1.7, 2.24, 2.42));
    p.chest += 0.05 * span(u, 1.5, 1.7, 2.1, 2.4);
  },
};
/** Another one: it is cold! He shakes himself, and then he has a look. */
const shakes = {
  long: 1.35, cues: [[0.98, (me) => me.blink()]],
  run(u, p) {
    const wet = span(u, 0.02, 0.1, 0.34, 0.5), shut = span(u, 0, 0.04, 0.4, 0.5);
    p.open *= 1 - 0.95 * shut;
    p.lower += 0.3 * shut;
    p.yaw += 0.5 * Math.sin(u * 34) * wet;
    p.roll += 0.12 * Math.sin(u * 34 - 0.9) * wet;
    p.twist += 0.16 * Math.sin(u * 34 - 1.5) * wet;
    p.Llift += 0.08 * wet;
    p.Rlift += 0.08 * wet;
    for (const side of SIDES) hold(p, side, "flap", 0.8 * span(u, 0, 0.16, 0.36, 0.7));
    p.gazeY -= 0.8 * span(u, 0.5, 0.58, 0.8, 0.88);
    p.nod -= 0.14 * span(u, 0.5, 0.66, 0.78, 0.96);
    glad(p, span(u, 0.9, 1, 1.18, 1.32));
  },
};
/** He looks after it as it runs down him, and up at you. */
const follows = {
  long: 1.35, cues: [[0.72, (me) => me.hop(1.7)]],
  run(u, p) {
    p.open *= 1 - 0.95 * span(u, 0, 0.04, 0.1, 0.2);
    p.eyeH += 0.24 * span(u, 0.12, 0.22, 0.5, 0.7);
    p.gazeY -= 0.95 * span(u, 0.16, 0.44, 0.62, 0.7);
    p.nod -= 0.24 * span(u, 0.16, 0.46, 0.6, 0.8);
    for (const side of SIDES) hold(p, side, "flap", span(u, 0.1, 0.4, 0.66, 1.1));
    glad(p, span(u, 0.72, 0.82, 1.14, 1.3));
  },
};
/** One hand is enough to see that it is good. */
const looks = {
  long: 1.5, cues: [[1.1, (me) => me.blink()]],
  run(u, p) {
    p.open *= 1 - 0.95 * span(u, 0, 0.04, 0.1, 0.2);
    hold(p, "R", seen, span(u, 0.06, 0.42, 0.92, 1.4));
    const at = span(u, 0.24, 0.32, 0.84, 0.92);
    p.gazeX += 0.7 * at;
    p.gazeY -= 0.6 * at;
    p.yaw += 0.22 * span(u, 0.26, 0.46, 0.8, 1);
    p.eyeH += 0.2 * span(u, 0.24, 0.34, 0.6, 0.8);
    p.nod -= 0.14 * span(u, 0.94, 1.06, 1.1, 1.24);
    glad(p, span(u, 0.92, 1.02, 1.26, 1.42));
  },
};
/** Up out of the ball he springs, long and thin. */
const springs = {
  long: 0.6, cues: [],
  run(u, p) {
    p.squash += 0.24 * bell(u - 0.11, 0.075) - 0.1 * bell(u - 0.36, 0.07);
    p.headUp += 0.1 * bell(u - 0.16, 0.08);
    p.wide -= 0.12 * bell(u - 0.11, 0.08);
  },
};
/** And something else sits on his head now: he feels it with both hands. */
const feels = {
  long: 1.75, cues: [[1.5, (me) => me.blink()]],
  run(u, p) {
    springs.run(u, p);
    const wide = span(u, 0, 0.08, 0.5, 0.7), up = span(u, 0.26, 0.34, 1.04, 1.12);
    p.eyeH += 0.34 * wide;
    p.eyeW += 0.1 * wide;
    p.gazeY += 0.95 * up;
    p.nod += 0.1 * up;
    hold(p, "L", lifted, span(u, 0.18, 0.5, 1.1, 1.56));
    hold(p, "R", lifted, span(u, 0.24, 0.56, 1.06, 1.52));
    const l = clamp(bell(u - 0.62, 0.075) + bell(u - 0.98, 0.075)), r = bell(u - 0.8, 0.075);
    hold(p, "L", onTop, l);
    hold(p, "R", onTop, r);
    p.roll += 0.09 * (r - l);
    p.headUp -= 0.03 * (l + r);
    glad(p, span(u, 1.12, 1.22, 1.5, 1.66));
  },
};
/** Round and round, and there he stands. Who am I now? */
const dizzy = {
  long: 2.1, cues: [[0.5, (me) => me.blink()], [1.32, (me) => me.hop(1.8)]],
  run(u, p) {
    const world = 1 - smooth(0.16, 0.74, u);
    p.roll += 0.4 * Math.sin(u * 11.5) * world;
    p.nod += 0.18 * Math.cos(u * 11.5) * world;
    p.leanX += 0.13 * Math.sin(u * 11.5 - 0.9) * world;
    p.odd += 0.34 * Math.sin(u * 11.5) * world;
    p.upper += 0.16 * world;
    p.eyeH += 0.3 * span(u, 0.6, 0.7, 1, 1.15);
    hold(p, "L", seen, span(u, 0.44, 0.8, 1.08, 1.54));
    hold(p, "R", seen, span(u, 0.48, 0.84, 1.12, 1.58));
    p.gazeY -= 0.7 * span(u, 0.7, 0.78, 1.1, 1.18);
    p.nod -= 0.16 * span(u, 0.7, 0.88, 1.08, 1.3);
    glad(p, span(u, 1.18, 1.28, 1.8, 1.96));
  },
};
/** Clicked on: it tickles. */
const tickles = {
  long: 1.3, cues: [[0.04, (me) => me.ripple(0.8, "belly", 3, 0.4)]],
  run(u, p) {
    const on = span(u, 0.02, 0.16, 0.9, 1.2);
    glad(p, on);
    p.squash += 0.03 * Math.sin(u * 26) * span(u, 0.06, 0.16, 0.6, 0.9) - 0.03 * on;
    p.roll += 0.1 * on;
    hold(p, "L", "belly", span(u, 0, 0.3, 0.86, 1.24));
    hold(p, "R", "belly", span(u, 0.04, 0.34, 0.9, 1.28));
  },
};
/** Yes: that is a name. */
const YES = [[0, 0], [0.16, 0.5], [0.36, -1], [0.56, 0.2], [0.76, -0.7], [1, 0]];
const swing = (u, points) => {
  if (u <= points[0][0]) return points[0][1];
  for (let i = 1; i < points.length; i++) if (u < points[i][0]) return mix(points[i - 1][1], points[i][1], smooth(points[i - 1][0], points[i][0], u));
  return points.at(-1)[1];
};
const nods = {
  long: 1.2, cues: [],
  run(u, p) {
    const n = swing(u, YES);
    p.nod += 0.24 * n;
    p.headUp += 0.03 * n;
    p.squash += 0.03 * swing(u - 0.07, YES);
    glad(p, span(u, 0.2, 0.32, 0.86, 1.06));
  },
};
/** The first time with his thumb. */
const agrees = {
  long: 1.9, cues: [[0.4, (me) => me.ripple(0.4)]],
  run(u, p) {
    const n = swing(u, YES);
    p.nod += 0.24 * n;
    p.headUp += 0.03 * n;
    p.squash += 0.03 * swing(u - 0.07, YES);
    glad(p, span(u, 0.2, 0.32, 1.4, 1.6));
    hold(p, "R", thumb, span(u, 0.04, 0.46, 1.36, 1.84));
    p.Ry += 0.1 * bell(u - 0.56, 0.14);
    p.roll += 0.07 * span(u, 0.1, 0.4, 1.3, 1.7);
  },
};

// ------------------------------------------------------------ hello
// "Get started": each of them has a short hello of his own. The third argument is what else he says of himself: `crown`, how much longer what
// grows on him is.
const beats = (u, from, to, quick) => Math.sin((u - from) * quick) * span(u, from, from + 0.1, to - 0.14, to);
const low = as("gives", { x: 1.5, y: 0.96, z: 0.86 });
const hellos = {
  /** A curtsy, and one arm opens. */
  veil: {
    long: 1.5, cues: [],
    run(u, p) {
      const down = span(u, 0.06, 0.44, 0.7, 1.14);
      p.squash -= 0.13 * down;
      p.nod -= 0.24 * down;
      p.leanZ += 0.08 * down;
      p.turn -= 0.22 * down;
      p.roll -= 0.12 * span(u, 0.1, 0.5, 0.8, 1.2);
      hold(p, "R", "thanks", span(u, 0, 0.36, 0.96, 1.42));
      hold(p, "L", low, span(u, 0.06, 0.46, 0.9, 1.4));
      glad(p, span(u, 0.34, 0.46, 1.1, 1.3));
    },
  },
  /** Here I am! And her head goes up once more. */
  peach: {
    long: 1.45, cues: [[0.12, (me) => { me.hop(1.9); me.loose.push("flopX", -4); }], [0.34, (me) => me.loose.push("flopZ", 5)]],
    run(u, p) {
      for (const side of SIDES) hold(p, side, "show", span(u, 0, 0.32, 0.9, 1.36));
      p.headUp += 0.2 * bell(u - 0.3, 0.1) - 0.05 * bell(u - 0.52, 0.07);
      p.squash += 0.1 * bell(u - 0.26, 0.1);
      p.roll += 0.14 * beats(u, 0.36, 1, 11);
      p.chest += 0.05 * span(u, 0.1, 0.4, 0.9, 1.2);
      glad(p, span(u, 0.26, 0.38, 1.05, 1.25));
    },
  },
  /** Exact: his hand goes to his head, stays there, and is down again. */
  kite: {
    long: 1.3, cues: [],
    run(u, p) {
      hold(p, "R", "temple", span(u, 0, 0.24, 0.74, 1.04));
      const up = span(u, 0.02, 0.2, 0.86, 1.1);
      p.squash += 0.05 * up;
      p.chest += 0.05 * up;
      p.nod += 0.1 * up - 0.22 * span(u, 0.8, 0.9, 0.96, 1.16);
      p.lower += 0.14 * up;
      p.cheek += 0.5 * up;
    },
  },
  /** A bow, and he has a long way down. */
  reed: {
    long: 1.6, cues: [],
    run(u, p) {
      const down = span(u, 0.08, 0.5, 0.74, 1.24);
      p.leanZ += 0.34 * down;
      p.nod -= 0.34 * down;
      p.turn -= 0.8 * span(u, 0, 0.4, 0.86, 1.36); // from the side, or nobody would see it
      p.headZ += 0.06 * down;
      hold(p, "R", "heart", span(u, 0, 0.36, 1.0, 1.5));
      hold(p, "L", "back", span(u, 0.04, 0.44, 1.0, 1.5));
      glad(p, span(u, 0.86, 1, 1.3, 1.5));
    },
  },
  /** He blazes up. */
  flare: {
    long: 1.45, cues: [[0.1, (me) => { me.hop(2.7); me.ripple(1, null, 4, 0.4); }]],
    run(u, p, c) {
      const on = span(u, 0.02, 0.28, 0.8, 1.2);
      c.crown += 0.9 * span(u, 0.08, 0.26, 0.5, 1);
      p.squash += 0.1 * bell(u - 0.24, 0.1) - 0.06 * bell(u - 0.03, 0.05);
      p.light += 0.12 * on;
      p.aura += 0.6 * on;
      for (const side of SIDES) hold(p, side, "up", span(u, 0.04, 0.42, 0.84, 1.36));
      glad(p, span(u, 0.16, 0.28, 1.05, 1.25));
    },
  },
  /** First his head goes up to see you better. His hand comes a little later. */
  drift: {
    long: 1.7, cues: [],
    run(u, p) {
      const up = span(u, 0, 0.36, 0.8, 1.34);
      p.headUp += 0.34 * up;
      p.squash += 0.08 * up;
      p.roll += 0.22 * span(u, 0.24, 0.6, 1, 1.5);
      hold(p, "R", "wave", span(u, 0.2, 0.62, 1.12, 1.6));
      p.Rax += 0.6 * beats(u, 0.56, 1.3, 9);
      p.Rx += 0.1 * beats(u, 0.56, 1.3, 9);
      glad(p, span(u, 0.36, 0.52, 1.24, 1.46));
    },
  },
  /** Up and down like a cushion, with his arms wide open. */
  puff: {
    long: 1.5, cues: [[0.08, (me) => me.hop(1.9)], [0.56, (me) => me.hop(1.6)]],
    run(u, p) {
      for (const side of SIDES) hold(p, side, "wide", span(u, 0, 0.36, 0.94, 1.42));
      p.squash += 0.12 * bell(u - 0.2, 0.09) - 0.1 * bell(u - 0.46, 0.08) + 0.08 * bell(u - 0.68, 0.09) - 0.07 * bell(u - 0.92, 0.08);
      p.wide += 0.05 * span(u, 0.1, 0.3, 0.9, 1.2);
      glad(p, span(u, 0.12, 0.24, 1.1, 1.3));
    },
  },
  /** Both hands, and both leaves. */
  bud: {
    long: 1.45, cues: [[0.1, (me) => { me.hop(1.8); me.loose.push("flopZ", 4); }], [0.42, (me) => me.loose.push("flopZ", -5)], [0.72, (me) => me.loose.push("flopZ", 4)]],
    run(u, p, c) {
      for (const side of SIDES) hold(p, side, "up", span(u, 0, 0.34, 0.92, 1.38));
      const beat = beats(u, 0.3, 1.04, 15);
      p.Lax += 0.6 * beat;
      p.Rax -= 0.6 * beat;
      p.roll += 0.1 * beat;
      c.crown += 0.14 * span(u, 0.1, 0.3, 0.9, 1.2);
      glad(p, span(u, 0.14, 0.26, 1.06, 1.26));
    },
  },
  /** Twice, because he is so small. */
  dew: {
    long: 1.4, cues: [[0.04, (me) => me.hop(2.3)], [0.5, (me) => me.hop(2.3)]],
    run(u, p) {
      hold(p, "R", "wave", span(u, 0, 0.3, 0.92, 1.34));
      p.Rax += 0.7 * beats(u, 0.24, 1.04, 17);
      p.eyeH += 0.16 * span(u, 0, 0.1, 0.9, 1.1);
      glad(p, span(u, 0.5, 0.62, 1.04, 1.24));
    },
  },
  /** At his ease: one hand on his hip, the other says hello. */
  sol: {
    long: 1.5, cues: [],
    run(u, p) {
      hold(p, "L", "hips", span(u, 0, 0.4, 0.98, 1.44));
      hold(p, "R", "wave", span(u, 0, 0.4, 0.96, 1.42));
      p.Rax += 0.4 * beats(u, 0.36, 1.1, 10);
      p.leanX -= 0.05 * span(u, 0.1, 0.5, 0.9, 1.3);
      p.nod += 0.12 * span(u, 0.1, 0.34, 0.5, 0.8);
      glad(p, span(u, 0.26, 0.4, 1.12, 1.34));
    },
  },
  /** A hand on his heart. */
  cairn: {
    long: 1.5, cues: [[0.42, (me) => me.ripple(0.5)]],
    run(u, p) {
      hold(p, "R", "thanks", span(u, 0, 0.4, 0.98, 1.44));
      p.nod -= 0.24 * span(u, 0.3, 0.52, 0.66, 0.96);
      p.leanZ += 0.06 * span(u, 0.24, 0.5, 0.7, 1.04);
      p.chest += 0.04 * span(u, 0.06, 0.34, 0.9, 1.2);
      glad(p, span(u, 0.6, 0.74, 1.14, 1.36));
    },
  },
};
const OTHERS = ["peach", "cairn", "bud", "veil", "sol", "dew", "puff", "flare"];
/** Whoever is new has one of these, and always the same. */
export const helloOf = (name) => {
  if (hellos[name]) return hellos[name];
  let n = 7;
  for (let i = 0; i < name.length; i++) n = (n * 31 + name.charCodeAt(i)) % 9973;
  return hellos[OTHERS[n % OTHERS.length]];
};

// ------------------------------------------------------------ and all of it
const FLIES = 0.5; // so long a drop is in the air
const FALLS = 0.56; // so long its colour takes from his crown down to his foot
const SEEDS = 3; // so many drops at a time; whoever clicks faster than that sends the last one off once more
const SMALL = 0.141; // half as wide a drop is, in units: as the dots on the page are
const SAID = 0.95; // so long after his hello has begun the page may go on
const PRESSED = 0.09; // so long a ball lies on the floor before he springs up out of it
const FIELD = { x: 0.12, y: -1 }; // where a name is written, if nobody says so
const BALL = { key: "ball" };
const [NONE, ALL] = [-0.41, 3.8]; // of a change: nothing of it is to be seen, and it is everywhere

/**
 * named(shape, dye): the name of a build for those two; both are whatever the app calls them, and have a `key`. dropped(dye): and of a drop.
 * clay: { shape, dye }, who he is before anybody has chosen. first: { shape, dye }, whom he becomes when nobody does. ready(name): whether
 * that one can be painted yet.
 */
export function createMaker({ named, dropped, clay, first, ready = () => true, seed = 1, add = addBuild }) {
  const soul = createSoul(named(clay.shape, clay.dye), { seed });
  const ball = (dye) => ballOf(named({ key: "cairn", like: "cairn" }, dye), add);

  let t = 0, dt = 0;
  let me = null;
  let asked = clay; // what the page said last
  let want = clay.shape; // the shape he goes for now
  let choices = 0;
  let dyed = { ...clay.dye, count: 0 }; // the colour that has reached him, and with which choice it came
  let is = { name: soul.name, ...clay }; // who he is
  // Who he is just turning into, how far that has come (`at`), and how: it "pours" down him, "comes" out of his heart, he "balls" up, he "pops".
  let to = null, at = NONE, how = null;
  let awake = 0, eyes = 0; // 0: he sleeps
  let b = 0, bv = 0, curls = false, held = 0; // how far he is a ball: a spring that is wanted at 0 or at 1
  let y = 0, vy = 0, flying = false; // how high he is, by his own weight
  let spin = 0, spins = 0, whirl = false, slows = null; // how far round, how fast, whether he goes on, and how he stops
  let crown = 1, cv = 0; // what grows on his head comes last, and swings
  const doing = []; // what he does, and what he was just doing: that runs out
  let turn = 0;
  const typed = { on: false, at: -9, name: "", said: "", place: null, weight: 0, nods: 0, thumbs: 0 };
  let blinks = 2.4;
  const eye = { x: 0, y: 0, on: 0 }; // the pointer
  const glance = [0, 0, 0]; // where a drop is, and how much he looks at it
  let greets = null, eager = 0; // he has been asked to say hello: when he began with it, and whom to tell; and then he is only waiting to go
  const c = { crown: 0 };

  // ---------------------------------------------------------- drops
  const drops = [];
  function dropFor(name) {
    let d = drops.find((o) => !o.flies);
    if (!d && drops.length < SEEDS) {
      d = { soul: createSoul(name, { seed: seed + 11 + drops.length }), flies: false };
      const own = d;
      d.soul.play({ long: Infinity, feelings: [], blinks: [], firm: 1, run: (_, p, it) => { if (own.flies) goes(own, p, it); } });
      drops.push(d);
    }
    if (!d) d = drops.reduce((a, o) => (o.from > a.from ? o : a));
    d.soul.be(name);
    return d;
  }
  const soon = []; // drops that cannot be painted yet: that takes a picture or two
  function flies_() {
    while (soon.length && ready(soon[0].name)) {
      const o = soon.shift();
      Object.assign(dropFor(o.name), { ...o, flies: true, landed: false, from: t, lands: t + FLIES });
    }
  }
  /** The top of him, on the stage. */
  const top = [0, 2, 0];
  function crownAt() {
    const { head } = soul.out ?? {};
    if (!head) return top;
    const { half, size } = soul.rig.now, c = clamp(b);
    top[0] = head[0];
    top[1] = mix(head[1] + 0.8 * half[1] * size, y + 1.86 * ROUND * soul.stance.squash, c);
    top[2] = head[2] + 0.06;
    return top;
  }
  function goes(d, p, it) {
    const u = clamp((t - d.from) / (d.lands - d.from));
    const [x1, y1, z1] = crownAt();
    // It goes up over him, and falls, as anything does that is thrown; only that it has just this much time for it.
    const high = Math.max(y1, d.at[1]) + 0.62;
    const r0 = Math.sqrt(high - d.at[1]), r1 = Math.sqrt(high - y1);
    const s = u * (r0 + r1) - r0;
    const past = t - d.lands; // it is there, and lies flat for a moment before it is gone
    const vx = x1 - d.at[0], up = -2 * s * (r0 + r1), fast = past > 0 ? 0 : Math.hypot(vx, up);
    const { seat, head, size = 1, hover = 0 } = it.rig.form.build;
    const small = ((d.at[3] ?? SMALL) / (head.w * size)) * (1 - 0.95 * ease(clamp(past / 0.1)));
    it.put({
      x: mix(d.at[0], x1, u), y: (past > 0 ? y1 : high - s * s) - small * (seat[1] + head.h) * size - hover, z: mix(d.at[2], z1, u),
      size: small, only: 1, crown: 0, sunk: 0,
    });
    p.eyes = 0;
    p.aura += 0.4;
    // Long as it goes, and flat as it lands.
    it.set("headSquash", mix(1 + 0.5 * smooth(1.5, 9, fast), 0.4, ease(clamp(past / 0.05))));
    // It lies in its own way, but for the moment in which it turns round up there.
    it.set("roll", past > 0 ? 0 : -Math.atan2(vx * Math.sign(up), Math.abs(up)) * smooth(1.5, 6, Math.abs(up)));
    if (past > 0.1) d.flies = false;
    if (past >= 0 && !d.landed) lands(d);
  }
  /** Plop. */
  function lands(d) {
    d.landed = true;
    // Something else has been chosen while it was in the air: then it only wets him.
    if (d.dye.count > dyed.count) dyed = d.dye;
    if (d.shape && want.key === clay.shape.key) want = d.shape;
    const free = 1 - clamp(b);
    me.body.push("headSquash", -4.2 * free);
    me.body.push("squash", -1.1);
    me.body.push("nod", -1.2 * free);
    me.ripple(0.7, [0, soul.rig.now.height * 0.97, 0.1], 4.2, 0.3);
    if (!curls && !whirl) does(awake < 0.5 ? wakes : [follows, shakes, looks][turn++ % 3]);
    awake = 1;
  }

  // ---------------------------------------------------------- what he does
  const stops = () => { for (const o of doing) o.out ??= t; };
  function does(play) {
    stops();
    doing.push({ play, from: t, told: 0, out: null });
    if (doing.length > 3) doing.shift();
  }
  const scratch = {};
  function acts(p) {
    for (let i = 0; i < doing.length; i++) {
      const o = doing[i], u = t - o.from;
      const w = o.out === null ? 1 : 1 - ease((t - o.out) / 0.18);
      if (u > o.play.long || w <= 0) {
        doing.splice(i--, 1);
        continue;
      }
      if (o.out === null) for (const { cues } = o.play; o.told < cues.length && cues[o.told][0] <= u; o.told++) cues[o.told][1](me);
      if (w === 1) {
        o.play.run(u, p, c);
        continue;
      }
      for (const k of KEYS) scratch[k] = p[k];
      const had = c.crown;
      o.play.run(u, scratch, c);
      c.crown = mix(had, c.crown, w);
      for (const k of KEYS) p[k] = mix(p[k], scratch[k], w);
    }
  }

  // ---------------------------------------------------------- who he is, and who he will be
  function begins(what, name, shape) {
    if (!ready(name)) return;
    how = what;
    to = { name, shape, dye: dyed };
    at = what === "pours" ? -0.2 : NONE + 0.02;
    if (what !== "pops") return;
    vy = 3.3;
    flying = true;
    crown = cv = 0;
    me.body.push("squash", 5);
    me.splash(0.9);
    awake = 1;
    does(greets ? springs : feels);
  }
  function becoming() {
    const wrong = is.shape.key !== want.key;
    // The first drop makes somebody of the clay.
    const poured = wrong && is.shape.key === clay.shape.key && dyed.falls && (to === null || to.shape.key === want.key);
    if (to === null) {
      if (is.shape.key === BALL.key) {
        // Curled up and on the floor: up he springs, as whoever is wanted now.
        if (held > PRESSED) begins("pops", named(want, dyed), want);
      } else if (poured) begins("pours", named(want, dyed), want);
      else if (wrong && whirl) {
        if (spins > 13) begins("comes", named(want, dyed), want);
      } else if (wrong && !(greets && is.shape.key === clay.shape.key)) begins("balls", ball(dyed), BALL);
      else if (is.dye.key !== dyed.key) begins(dyed.falls ? "pours" : "comes", named(is.shape, dyed), is.shape);
    }
    // Nobody has chosen, and he is asked to begin: he becomes himself, from his heart outwards.
    if (to === null && wrong && greets && is.shape.key === clay.shape.key && !dyed.falls) begins("comes", named(want, dyed), want);
    const now = to?.shape.key ?? is.shape.key;
    // Once he is a ball there is only one way out of it, even if he is to spin meanwhile.
    curls = is.shape.key === BALL.key ? how !== "pops" || to === null || now !== want.key
      : wrong && now !== want.key && !whirl && !poured && !(greets && is.shape.key === clay.shape.key);
    if (curls && b < 0.05 && !flying) {
      // Off he goes, and curls up on his way.
      vy = 3.1;
      flying = true;
      me.body.push("squash", 0.9);
      stops();
    }
    // Into a ball by an even pull, out of it like a spring that was held.
    const w = curls ? 17 : 21, calm = curls ? 1 : 0.6;
    for (let i = 0; i < 2; i++) {
      bv += (w * w * ((curls ? 1 : 0) - b) - 2 * calm * w * bv) * (dt / 2);
      b += bv * (dt / 2);
    }
    held = curls && b > 0.96 && !flying ? held + dt : 0;

    if (to === null) return;
    // It is only let go of when it has turned round, and not when it has hardly begun.
    const least = curls === (how === "pops") ? NONE : NONE + 0.02;
    const goal = Math.max(least, how === "balls" ? mix(NONE, ALL + 0.05, smooth(0.04, 0.9, b)) : how === "pops" ? mix(ALL + 0.05, NONE, smooth(0.08, 0.96, b)) : ALL + 0.05);
    // What was poured over him takes its time. If somebody waits for it, it hurries.
    const hurry = curls || dyed.key !== to.dye.key;
    const fast = how === "pours" ? (hurry ? 30 : (ALL - NONE) / FALLS) : how === "comes" ? (hurry ? 30 : 9) : how === "balls" ? 22 : 34;
    at += clamp(goal - at, -fast * dt, fast * dt);
    me.becomes(to.name, at, how === "pours" ? { falls: 1, light: 0.4, rise: 0.5, ragged: 1.7 } : how === "comes" ? { light: 0.8, rise: 1 } : { light: 0, rise: 0 });
    if (at > ALL - 0.05) is = to;
    if (at > ALL - 0.05 || at <= -0.4) to = null;
  }

  /** Hello! And when that is said he only waits to go: up and down on his toes, for as long as it takes. */
  function meets(p) {
    if (greets && greets.at === null && awake > 0 && !curls && Math.abs(b) < 0.3 && !whirl && !slows && !(to && how === "comes" && at < 0.9)) {
      greets.at = t;
      does(helloOf((is.shape.key === clay.shape.key || is.shape.key === BALL.key ? want : is.shape).soul));
    }
    if (greets?.told && greets.at !== null && t - greets.at > SAID) {
      greets.told();
      greets.told = null;
    }
    // What, me? That comes at once; a hand takes a third of a second.
    const oh = greets && greets.at !== null ? span(t - greets.at, 0, 0.06, 0.16, 0.36) : 0;
    p.eyeH += 0.3 * oh;
    p.headUp += 0.05 * oh;
    p.squash += 0.035 * oh;
    const on = greets && greets.at !== null && t - greets.at > 0.9;
    eager += ((on ? 1 : 0) - eager) * (1 - Math.exp(-dt * 5));
    if (eager < 0.003) return;
    const up = Math.sin((t - (greets?.at ?? 0)) * 7);
    p.chest += 0.04 * eager;
    p.squash += (0.012 + 0.022 * up) * eager;
    p.headUp += 0.012 * up * eager;
    glad(p, 0.8 * eager);
  }
  function moves(p) {
    const extra = c.crown;
    c.crown = 0;
    if (flying) {
      vy -= 21 * dt;
      y += vy * dt;
      if (y <= 0) {
        const hit = -vy;
        [y, vy, flying] = [0, 0, false];
        me.body.push("squash", -0.62 * hit * mix(1, 1.5, clamp(b)));
        me.loose.push("bellyY", -0.3 * hit);
        me.splash(clamp(0.24 * hit, 0, 0.9));
      }
    }
    if (whirl) {
      spins += (24 - spins) * (1 - Math.exp(-dt * 6.5));
      spin += spins * dt;
      // Once he is who he should be he may stop: where he faces you, after most of another turn, as a top runs out.
      if (to === null && is.shape.key === want.key && is.dye.key === dyed.key && spin > 2.1 * TAU) {
        const left = TAU * Math.ceil(spin / TAU + 0.7) - spin;
        slows = { from: t, at: spin, left, long: (2.4 * left) / spins };
        whirl = false;
      }
    } else if (slows) {
      const u = clamp((t - slows.from) / slows.long);
      const before = spin;
      spin = slows.at + slows.left * (1 - (1 - u) ** 2.4);
      if (dt > 0) spins = (spin - before) / dt;
      if (u >= 1) {
        slows = null;
        spin = spins = 0;
        does(dizzy);
      }
    }
    // What grows on him goes in as he curls up, and comes out last of all.
    const ball_ = clamp(b), wants = 1 - smooth(0.05, 0.5, b);
    if (curls) [crown, cv] = [Math.min(crown, wants), 0];
    else {
      cv += (900 * (wants - crown) - 26 * cv) * dt;
      crown = Math.max(0, crown + cv * dt);
    }
    me.put({ y, turn: spin, crown: crown * (1 + extra), bare: smooth(0.1, 0.8, ball_) });
    p.headUp += me.rig.inside(2) * smooth(0, 1, ball_) + 0.3 * Math.max(0, -b);
    p.squash += 0.26 * Math.max(0, -b);
    p.open *= 1 - smooth(0.1, 0.4, ball_);
    p.eyes *= 1 - smooth(0.5, 0.8, ball_);
    p.nod -= 0.3 * ball_;
    // Going round he sees nothing, and his arms fly out.
    const whirls = clamp(Math.abs(spins) / 14);
    p.open *= 1 - 0.7 * whirls;
    p.squash += 0.05 * whirls;
    for (const side of SIDES) hold(p, side, "wide", 0.8 * whirls);
  }

  // ---------------------------------------------------------- how he stands when nothing happens
  function stands(p) {
    for (const side of SIDES) hold(p, side, "rest");
    asleep(p, 1 - eyes, t);
    p.roll += 0.05 * drift(t * 0.5, seed + 5) * eyes;
    p.leanX += 0.03 * drift(t * 0.4, seed + 3) * eyes;
    // The pointer, when it is near; and he looks about a little by himself.
    const { on } = eye;
    p.gazeX += (0.55 * eye.x * on + 0.3 * Math.round(1.4 * drift(t * 0.27, seed + 8)) * (1 - on)) * eyes;
    p.gazeY += 0.5 * eye.y * on * eyes;
    p.yaw += 0.36 * eye.x * on * eyes;
    p.nod += 0.2 * eye.y * on * eyes;
    if (eyes > 0.5 && t > blinks) {
      if (!doing.length) me.blink();
      blinks = t + 2.2 + 3 * Math.abs(drift(t * 3.1, seed + 9));
    }
  }
  /** He looks at whatever comes flying: his eyes at once, his head behind them. And just before it falls on him he ducks. */
  function watches(p) {
    let d = null, ducks = 0;
    for (const o of drops) if (o.flies) {
      if (!o.landed && (!d || o.from > d.from)) d = o;
      ducks = Math.max(ducks, span(t - o.lands, -0.12, -0.03, 0.02, 0.16));
    }
    const { head } = soul.out ?? {};
    if (d && head) {
      const from = d.soul.stance.at;
      glance[0] = clamp((from[0] - head[0]) * 0.9, -1, 1);
      glance[1] = clamp((from[1] + 0.2 - head[1]) * 0.9, -1, 1);
    }
    glance[2] += ((d && head ? 1 : 0) - glance[2]) * (1 - Math.exp(-dt * 26));
    const w = glance[2];
    p.gazeX = mix(p.gazeX, glance[0], w);
    p.gazeY = mix(p.gazeY, glance[1], w);
    p.yaw = mix(p.yaw, 0.5 * glance[0], 0.9 * w);
    p.nod = mix(p.nod, 0.3 * glance[1], 0.9 * w);
    p.eyeH += 0.2 * w * eyes;
    p.open *= 1 - 0.95 * ducks;
    p.lower += 0.24 * ducks * eyes;
    p.headUp -= 0.05 * ducks;
    p.Llift += 0.07 * ducks;
    p.Rlift += 0.07 * ducks;
  }
  /** Somebody writes his name: he looks there, and listens. When it has been quiet for a moment, and it is a name, he says yes to it. */
  function hears(p) {
    const since = t - typed.at;
    const on = typed.on && since < (typed.name ? 0.8 : 2.6);
    if (typed.on && !on) {
      typed.on = false;
      if (typed.name && typed.name !== typed.said) {
        typed.said = typed.name;
        does(typed.thumbs++ ? nods : agrees);
      }
    }
    typed.weight += ((on ? 1 : 0) - typed.weight) * (1 - Math.exp(-dt * (on ? 15 : 9)));
    const w = typed.weight;
    if (w < 0.003) return;
    const x = clamp((typed.place ?? FIELD).x, -1, 1);
    hold(p, "R", "hark", ease(w));
    p.gazeX = mix(p.gazeX, 0.5 * x, w);
    p.gazeY = mix(p.gazeY, -0.85, w);
    p.yaw = mix(p.yaw, 0.14 + 0.2 * x, w);
    // At every key a very little nod.
    p.nod = mix(p.nod, -0.2, w) - 0.07 * w * bell(since - 0.09, 0.07);
    p.roll = mix(p.roll, 0.16, w) + 0.04 * w * Math.sin(typed.nods * 2.4) * bell(since - 0.1, 0.09);
    p.leanX += 0.05 * w;
    p.leanZ += 0.05 * w;
    p.eyeH += 0.1 * w * eyes;
  }

  soul.play({
    long: Infinity, feelings: [], blinks: [], firm: 0.6, // how he is pressed and drawn out is said here; the rest of it is his own weight
    run(now, p, it) {
      me = it;
      dt = Math.min(0.05, Math.max(0, now - t));
      t = now;
      eyes += (awake - eyes) * (1 - Math.exp(-dt * 14));
      flies_();
      if (dt > 0) becoming();
      stands(p);
      hears(p);
      meets(p);
      acts(p);
      watches(p);
      moves(p);
    },
  });

  const list = [soul];
  return {
    soul,
    /** Everybody who is to be painted now, the furthest first. */
    get souls() {
      list.length = 1;
      for (const d of drops) if (d.flies) list.push(d.soul);
      return list;
    },
    get drops() { return drops.map((d) => d.soul); },
    /** The builds that have to be ready for that. */
    get names() {
      const out = [is.name];
      if (to) out.push(to.name);
      for (const d of drops) if (d.flies) out.push(d.soul.name);
      return out;
    },
    get time() { return t; },
    get awake() { return awake > 0; },
    /** Who he is now: { name, shape, dye }. */
    get now() { return is; },
    /** Whether he is who he has been asked to be, and nothing is under way any more. */
    get done() { return to === null && !whirl && Math.abs(b) < 0.02 && is.shape.key === asked.shape.key && is.dye.key === asked.dye.key; },
    /** Before anybody sees him: he has been asleep for a while. */
    settles(cam, screen) { for (let i = 0; i < 45; i++) soul.step(1 / 30, cam, screen); },
    step(seconds, cam, screen) {
      soul.step(seconds, cam, screen);
      for (const d of drops) if (d.flies) d.soul.step(seconds, cam, screen);
    },
    /** Another shape, another dye, or both. from: where on the stage a drop of it begins, [x, y, z, how large]; without one it comes out of his heart. */
    choose(shape, dye, from = null) {
      const unborn = asked === clay || (want.key === clay.shape.key && is.shape.key === clay.shape.key);
      const other = shape.key !== asked.shape.key, colour = dye.key !== asked.dye.key;
      asked = { shape, dye };
      if (!other && !colour) return;
      // The first drop makes him who he was meant to be. Any other head he goes and gets himself.
      const poured = from && (unborn ? shape.key === first.shape.key : !other);
      if (!poured) {
        want = shape;
        if (colour) dyed = { ...dye, falls: false, count: ++choices };
        awake = 1;
        return;
      }
      soon.push({ name: dropped(dye), shape: unborn ? shape : null, dye: { ...dye, falls: true, count: ++choices }, at: [...from] });
      if (soon.length > SEEDS) soon.shift();
    },
    /** He spins, and stops as this one. */
    surprise(shape, dye) {
      asked = { shape, dye };
      want = shape;
      dyed = { ...dye, falls: false, count: ++choices };
      awake = 1;
      if (!whirl && !slows) spins = -9; // first the other way, as anybody does who wants to turn
      whirl = true;
      slows = null;
      stops();
    },
    /** He says hello, in his own way, and then he is ready to go. Comes true when it has been said. */
    hello() {
      typed.on = false;
      if (asked === clay) {
        asked = first;
        want = first.shape;
        dyed = { ...first.dye, falls: false, count: ++choices };
        awake = 1;
      }
      return new Promise((told) => (greets = { at: null, told }));
    },
    /** Not yet, after all: he stands there as before. */
    back() {
      greets?.told?.();
      greets = null;
    },
    types(name, place = null) {
      if (greets) return;
      Object.assign(typed, { on: true, at: t, name: name.trim(), place, nods: typed.nods + 1 });
    },
    look(x, up, on) { Object.assign(eye, { x, y: up, on: 0.8 * on }); },
    poke() { if (awake > 0 && !curls && !whirl) does(tickles); },
  };
}
