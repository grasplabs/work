import { clamp, ease, mix } from "../agents/orb/engine.ts";
import { snapBeats } from "./snap.ts";

// How Stephen gets from one place to the next, as poses over time and
// nothing else: the actor (stephen-actor.tsx) draws them, and turns and
// shapes the sphere itself from the same pose. Two journeys are acted out,
// with a wind-up a person has time to see: off the tray's edge into the
// conversation, and from the summary to his thanks, a turn and a jump for
// joy. To the summary's corner he glides, in no hurry. Any other way is one
// short hop. A journey interrupted, by another
// place to be, goes on as a hop from the very pose on screen.

/** Where the ground is in the Orb's box, from its top (0) to its bottom (1): the underside of the sphere. */
export const stephenGround = 0.855;

/** How much of him, at his size, is over his feet at the most: his stretched box, and the corner that swings up as he leans. */
const overFeet = stephenGround * 1.14 + 0.09;

/**
 * His shadow where he touches a surface: on the one he leaves or the one he lands on, never on the
 * way between them, where there is nothing under him to fall on.
 */
interface Contact {
  x: number;
  ground: number;
  size: number;
  /** None in the air (0), all of it as he stands (1). */
  strength: number;
}

/** The point under his feet, even in flight. All distances in stage pixels, angles of the sphere in radians. */
export interface Pose {
  x: number;
  ground: number;
  vx: number;
  vy: number;
  size: number;
  lift: number;
  stretch: number;
  /** The whole figure tipped over, in degrees. */
  lean: number;
  /** The sphere turned on the spot, and tilted, on top of where he looks. */
  yaw: number;
  roll: number;
  /** Where the journey has him look, each way -1 to 1 and up positive, and how much it does (0 to 1). */
  gazeX: number;
  gazeY: number;
  gaze: number;
  excitement: number;
  smile: number;
  contact: Contact;
}

/** At rest at a place: `rect` with him in its middle, on its ground, `size` the side of his box. */
export const standing = ({
  rect,
  size,
}: {
  id: string;
  rect: { x: number; y: number; width: number; height: number };
  size: number;
}): Pose => {
  const x = rect.x + rect.width / 2;
  const ground = rect.y + rect.height - size * (1 - stephenGround);
  return {
    x,
    ground,
    vx: 0,
    vy: 0,
    size,
    lift: 0,
    stretch: 1,
    lean: 0,
    yaw: 0,
    roll: 0,
    gazeX: 0,
    gazeY: 0,
    gaze: 0,
    excitement: 0,
    smile: 0,
    contact: { x, ground, size, strength: 1 },
  };
};

/** One way to get about: how long it takes, and the pose `ms` into it. */
export interface Move {
  span: number;
  at: (from: Pose, to: Pose, ms: number) => Pose;
}

// ---- The hop -----------------------------------------------------------------------------------

// A gentle crouch, then buoyant flight and soft settle. Redirecting mid-air skips the crouch.
const takeoff = 0.08;
const touchdown = 0.74;

/** The shadow through the flight (0 to 1): gone as he leaves, back under him on the last of the way down. */
const contactAt = (from: Contact, to: Contact, t: number): Contact =>
  t < 0.5
    ? { ...from, strength: from.strength * (1 - ease(0, 0.14, t)) }
    : { ...to, strength: ease(0.72, 1, t) };

/** Cubic Hermite position & derivative with arrival velocity 0 so mid-air redirects curve smoothly. */
const hermite = (
  p0: number,
  p1: number,
  m0: number,
  t: number
): { value: number; rate: number } => {
  const t2 = t * t;
  const t3 = t2 * t;
  return {
    value:
      (2 * t3 - 3 * t2 + 1) * p0 +
      (t3 - 2 * t2 + t) * m0 +
      (-2 * t3 + 3 * t2) * p1,
    rate:
      (6 * t2 - 6 * t) * p0 +
      (3 * t2 - 4 * t + 1) * m0 +
      (-6 * t2 + 6 * t) * p1,
  };
};

/** The shortest way back from a turn: a spin cut off goes on to the nearest way he faces ahead. */
const leftOfTurn = (yaw: number): number =>
  Math.atan2(Math.sin(yaw), Math.cos(yaw));

const hopping = (
  from: Pose,
  to: Pose,
  progress: number,
  span: number
): Pose => {
  const wait =
    from.lift > 0 || Math.hypot(from.vx, from.vy) > 0.02 ? 0 : takeoff;
  if (progress < wait) {
    return {
      ...from,
      stretch: mix(from.stretch, 0.88, ease(0, wait, progress)),
    };
  }
  if (progress >= touchdown) {
    const land = (progress - touchdown) / (1 - touchdown);
    const settle = (1 - land) * (1 - land);
    const bounce = Math.sin(2 * Math.PI * land) * settle;
    return {
      ...to,
      stretch: 1 - (bounce > 0 ? 0.13 : 0.045) * bounce,
      lift: Math.max(0, -bounce) * to.size * 0.02,
      smile: mix(1, to.smile, ease(0.55, 1, land)),
    };
  }
  const flightMs = Math.max(1, (touchdown - wait) * span);
  const t = (progress - wait) / (touchdown - wait);
  const glide = ease(0, 1, t);
  const arc = Math.sin(Math.PI * t) ** 0.85;
  const dx = to.x - from.x;
  const dy = to.ground - from.ground;
  const distance = Math.hypot(dx, dy);
  // Carry momentum smoothly across rapid redirects; damp slightly if reversing direction so he turns cleanly.
  const sameX = from.vx * dx >= 0 ? 0.65 : 0.25;
  const sameY = from.vy * dy >= 0 ? 0.65 : 0.25;
  const mx = clamp(from.vx * flightMs * sameX, -180, 180);
  const my = clamp(from.vy * flightMs * sameY, -140, 140);
  const hx = hermite(from.x, to.x, mx, t);
  const hy = hermite(from.ground, to.ground, my, t);
  // Limit the whole parabola, not individual frames (which would flatten the top).
  // For available headroom a and b at the ends, (1-t)a + tb >= 4t(1-t)h
  // throughout the flight when h <= (sqrt(a) + sqrt(b))² / 4.
  const room = (p: Pose) =>
    Math.sqrt(Math.max(0, p.ground - p.lift - p.size * overFeet));
  const height = Math.min(
    clamp(distance * 0.16, 26, 46),
    (room(from) + room(to)) ** 2 / 4
  );
  // Never stack fresh arc height on top of mid-air lift when redirecting rapidly across cards.
  const extra = Math.max(0, height - from.lift * 0.8);
  const back = 1 - ease(0, 0.6, t);
  return {
    x: hx.value,
    ground: hy.value,
    vx: hx.rate / flightMs,
    vy: hy.rate / flightMs,
    size: mix(from.size, to.size, glide),
    lift: from.lift * (1 - glide) + extra * arc,
    stretch:
      mix(wait === 0 ? from.stretch : 0.9, 1, ease(0, 0.3, t)) +
      0.11 * arc * ease(0, 0.3, t),
    lean:
      mix(from.lean, 8.5 * clamp(dx / 120, -1, 1), ease(0, 0.42, t)) *
      (1 - ease(0.55, 1, t)),
    yaw: leftOfTurn(from.yaw) * back,
    roll: from.roll * back,
    gazeX: from.gazeX,
    gazeY: from.gazeY,
    gaze: from.gaze * back,
    excitement:
      mix(from.excitement, 1, ease(0, 0.38, t)) * (1 - ease(0.62, 0.93, t)),
    smile: from.smile * (1 - ease(0, 0.35, t)) + ease(0.76, 1, t),
    contact: contactAt(from.contact, to.contact, t),
  };
};

const hop = (span: number): Move => ({
  span,
  at: (from, to, ms) => hopping(from, to, clamp(ms / span), span),
});

/** Smooth, responsive flight time (~380-460ms): fluid without feeling sluggish or twitchy. */
const hopSpan = (from: Pose, to: Pose): number => {
  const distance = Math.hypot(to.x - from.x, to.ground - from.ground);
  return clamp(370 + distance * 0.14, 380, 460);
};

// ---- What both acted journeys are made of --------------------------------------------------------

/** A value through its marks, `[ms, value]` in order, easing from each to the next. */
type Marks = readonly (readonly [at: number, value: number])[];

const through = (marks: Marks, ms: number): number => {
  let [from = [0, 0]] = marks;
  for (const to of marks.slice(1)) {
    if (ms < to[0]) {
      return mix(from[1], to[1], ease(from[0], to[0], ms));
    }
    from = to;
  }
  return from[1];
};

/** A leap's time, 0 to 1, gathering speed over its first moment so he never starts at full speed. */
const gathering = 0.16;
const gathered = (t: number): number =>
  (t < gathering ? (t * t) / (2 * gathering) : t - gathering / 2) /
  (1 - gathering / 2);

/** When he is highest, 0 to 1, in a leap to a place `rise` higher, its top `over` the higher of the two. */
const highestAt = (rise: number, over: number): number => {
  const top = Math.max(0, rise) + over;
  const up = Math.sqrt(top);
  return up / Math.max(up + Math.sqrt(top - rise), 0.001);
};

/**
 * How high he is over where he left, at `t` of a leap to a place `rise` higher (lower when
 * negative), its top `over` the higher of the two: one gravity all the way, so he hangs at the top
 * and comes down faster the further it is.
 */
const leap = (rise: number, over: number, t: number): number => {
  const top = Math.max(0, rise) + over;
  const turn = highestAt(rise, over);
  return t < turn
    ? top * (1 - ((turn - t) / turn) ** 2)
    : top - (top - rise) * ((t - turn) / (1 - turn)) ** 2;
};

/** The leap of a journey, in the air from `off` to `down` ms, `over` high where the window has it. */
interface Leap {
  off: number;
  down: number;
  over: number;
}

/** Where he is on it `ms` into the journey: his place, his size and the shadow he leaves or comes down on. */
const leaping = (
  from: Pose,
  to: Pose,
  { off, down, over }: Leap,
  ms: number
): Pick<Pose, "x" | "ground" | "size" | "lift" | "contact"> => {
  const t = gathered(clamp((ms - off) / (down - off)));
  const glide = ease(0, 1, t);
  const dx = to.x - from.x;
  const rise = from.ground - to.ground;
  const sizeAt = (at: number) => mix(from.size, to.size, ease(0.3, 1, at));
  // Never over the window's top, at the size he has as he is highest.
  const tall = sizeAt(highestAt(rise, over)) * overFeet;
  const room = Math.max(0, Math.min(from.ground, to.ground) - tall);
  // Straight down under him it would read as a drop: a little to the side and back makes it a jump.
  const drift = Math.abs(dx) < 24 ? 12 * Math.sin(Math.PI * t) : 0;
  const ground = mix(from.ground, to.ground, glide);
  const feet = from.ground - leap(rise, Math.min(over, room), t);
  const leaving = ms < (off + down) / 2;
  return {
    x: mix(from.x, to.x, glide) + drift,
    ground,
    lift: ms >= down ? 0 : ground - feet,
    size: sizeAt(t),
    contact: leaving
      ? {
          ...from.contact,
          strength: from.contact.strength * (1 - ease(off, off + 90, ms)),
        }
      : { ...to.contact, strength: ease(down - 90, down, ms) },
  };
};

/** How fast a way goes on screen, measured over its last moment: what a journey cut off goes on with. */
const step = 4;
const paced =
  (at: Move["at"]): Move["at"] =>
  (from, to, ms) => {
    const now = at(from, to, ms);
    const before = at(from, to, Math.max(0, ms - step));
    return {
      ...now,
      vx: (now.x - before.x) / step,
      vy: (now.ground - before.ground) / step,
    };
  };

/** Which way he goes: -1 to the left, 1 to the right, as little as he goes to a side. */
const sideOf = (from: Pose, to: Pose): number =>
  clamp((to.x - from.x) / 120, -1, 1);

const degrees = Math.PI / 180;

// ---- Off the edge, into the conversation ----------------------------------------------------------

/**
 * From his perch on the tray into the conversation: he looks where he is going and sinks, feet
 * where they are; pushes off, hangs for a moment, comes down into his place growing to his size
 * there, and settles with a short smile.
 */
const enter: Move = {
  span: 1120,
  at: paced((from, to, ms) => {
    const side = sideOf(from, to);
    return {
      ...to,
      ...leaping(from, to, { off: 210, down: 870, over: 40 }, ms),
      stretch: through(
        [
          [0, from.stretch],
          [180, 0.9],
          [300, 1.08],
          [470, 1],
          [760, 1.05],
          [870, 1.03],
          [925, 0.92],
          [1035, 1.025],
          [1120, 1],
        ],
        ms
      ),
      lean: through(
        [
          [0, from.lean],
          [180, 5 * side],
          [420, 4 * side],
          [780, 0],
        ],
        ms
      ),
      gazeX: side,
      gazeY: to.ground > from.ground ? -0.9 : 0.5,
      gaze: through(
        [
          [0, 0],
          [150, 1],
          [560, 1],
          [860, 0],
        ],
        ms
      ),
      excitement: through(
        [
          [0, from.excitement],
          [180, 0.25],
          [340, 1],
          [620, 0.8],
          [900, 0],
        ],
        ms
      ),
      smile: through(
        [
          [0, from.smile],
          [180, 0],
          [840, 0],
          [930, 1],
          [1020, 1],
          [1120, to.smile],
        ],
        ms
      ),
    };
  }),
};

// ---- To the corner of the summary ------------------------------------------------------------------

/** When he is there, in ms; the rest of the glide he settles. */
const cornerAt = 1300;

/** Slow out of his place, quickest early on, and a long while coming to rest. */
const drifting = (t: number): number => {
  const u = 1 - (1 - t) ** 1.3;
  return u ** 3 * (10 - 15 * u + 6 * u * u);
};

/**
 * From the conversation to the corner beside the cards: one long curve, across first and down
 * after, a breath off the ground, leaning into it and coming upright as he lands.
 */
export const toCorner: Move = {
  span: 1560,
  at: paced((from, to, ms) => {
    const t = clamp(ms / cornerAt);
    const across = drifting(t);
    const down = drifting(clamp((ms - 90) / (cornerAt - 90)));
    const side = sideOf(from, to);
    const distance = Math.hypot(to.x - from.x, to.ground - from.ground);
    // Cut off on another way, he carries its speed into this one and lets it go.
    const carry = ms * (1 - t) ** 3;
    const room = Math.max(
      0,
      Math.min(from.ground, to.ground) - Math.max(from.size, to.size) * overFeet
    );
    const height = Math.min(clamp(distance * 0.06, 8, 40), room);
    const back = 1 - ease(0, 0.5, t);
    return {
      ...to,
      x: mix(from.x, to.x, across) + clamp(from.vx, -0.6, 0.6) * carry,
      ground:
        mix(from.ground, to.ground, down) + clamp(from.vy, -0.6, 0.6) * carry,
      size: mix(from.size, to.size, across),
      lift: from.lift * back + height * Math.sin(Math.PI * across),
      stretch: through(
        [
          [0, from.stretch],
          [190, 0.97],
          [550, 1.035],
          [1180, 1.005],
          [1310, 0.965],
          [1440, 1.008],
          [1560, 1],
        ],
        ms
      ),
      lean: through(
        [
          [0, from.lean],
          [450, 6.5 * side],
          [980, 2.5 * side],
          [1300, -1.5 * side],
          [1560, 0],
        ],
        ms
      ),
      yaw: leftOfTurn(from.yaw) * back,
      roll: from.roll * back,
      gazeX: side,
      gazeY: to.ground > from.ground ? -0.6 : 0.4,
      gaze: through(
        [
          [0, 0],
          [260, 0.9],
          [920, 0.7],
          [1340, 0],
        ],
        ms
      ),
      excitement: through(
        [
          [0, from.excitement],
          [500, 0.3],
          [1200, 0],
        ],
        ms
      ),
      smile: through(
        [
          [0, from.smile],
          [360, 0],
          [1130, 0],
          [1330, 0.7],
          [1560, to.smile],
        ],
        ms
      ),
      contact: contactAt(from.contact, to.contact, t),
    };
  }),
};

// ---- A turn and a jump for joy ---------------------------------------------------------------------

/** Where the turn begins and ends, in ms. */
const turnFrom = 150;
const turnTo = 820;

/** How far round he is, 0 to 1: quickly into it, and a long while coming out of it. */
const round = (ms: number): number =>
  1 - (1 - clamp((ms - turnFrom) / (turnTo - turnFrom)) ** 1.6) ** 2.4;

/**
 * From the summary they agreed to, to his thanks: he winds up and turns right round, gathers
 * himself on the spot, jumps, and settles facing them. The turn is the sphere's own, so his eyes go
 * round the back of it.
 */
const celebrate: Move = {
  span: 2100,
  at: paced((from, to, ms) => {
    const side = sideOf(from, to);
    const way = side < 0 ? -1 : 1;
    const turned = round(ms);
    const wound = -19 * ease(0, turnFrom, ms);
    // All the way round is where he began: exactly, not but for a rounding.
    const turning = turned < 1;
    const aloft = turning ? Math.sin(Math.PI * turned) ** 2 : 0;
    const rebound = through(
      [
        [1830, 0],
        [1925, 5],
        [2020, 0],
      ],
      ms
    );
    const jump = leaping(from, to, { off: 1110, down: 1760, over: 76 }, ms);
    return {
      ...to,
      ...jump,
      // A breath off the ground as he turns, his shadow drawing in under him.
      lift: jump.lift + 18 * aloft + rebound,
      contact: {
        ...jump.contact,
        strength: jump.contact.strength * (1 - 0.58 * aloft),
      },
      yaw: turning ? way * degrees * mix(wound, 360, turned) : 0,
      roll:
        way *
        degrees *
        ((turning ? 9 * Math.sin(2 * Math.PI * turned) : 0) +
          through(
            [
              [0, 0],
              [660, 0],
              [820, -6],
              [1020, 0],
              [1720, 0],
              [1830, 5],
              [1970, -2],
              [2100, 0],
            ],
            ms
          )),
      stretch: through(
        [
          [0, from.stretch],
          [150, 0.96],
          [420, 1.04],
          [820, 1],
          [1030, 0.84],
          [1080, 0.84],
          [1210, 1.12],
          [1420, 1],
          [1660, 1.06],
          [1760, 1.04],
          [1825, 0.89],
          [1965, 1.035],
          [2100, 1],
        ],
        ms
      ),
      lean: through(
        [
          [0, from.lean],
          [150, 0],
          [1070, 0],
          [1220, 5 * side],
          [1700, 0],
        ],
        ms
      ),
      gazeX: side,
      gazeY: 0.7,
      gaze: through(
        [
          [0, 0],
          [120, 0.7],
          [400, 0],
          [840, 0],
          [1020, 0.9],
          [1500, 0.5],
          [1760, 0],
        ],
        ms
      ),
      excitement: through(
        [
          [0, from.excitement],
          [820, 0.2],
          [1070, 0.35],
          [1220, 1],
          [1500, 0.7],
          [1760, 0],
        ],
        ms
      ),
      smile: from.smile * (1 - ease(0, 150, ms)),
    };
  }),
};

/** The breath before the speech cloud opens, after he has settled on the edge. */
export const greetingAt = (phone: boolean) => (phone ? 950 : 1860);

export const welcomeMove = (phone: boolean): Move => ({
  span: greetingAt(phone) + 680,
  at: paced((_from, to, ms) => {
    const down = phone ? 650 : 1560;
    const size = to.size * 0.69;
    const peek = -size * 0.46;
    const from = peek - size * 0.16;
    const t = clamp((ms - 1120) / 440);
    const top = 30;
    const peak =
      Math.sqrt(top - from) / (Math.sqrt(top - from) + Math.sqrt(top));
    const rise = mix(
      -size * 1.12,
      peek,
      1 - (1 - clamp((ms - 320) / 330)) ** 3
    );
    const jump =
      t < peak
        ? top - (top - from) * ((peak - t) / peak) ** 2
        : top * (1 - ((t - peak) / (1 - peak)) ** 2);
    const desktop =
      ms < 1120 ? rise - size * 0.16 * ease(1000, 1120, ms) : jump;
    const landing = ms - down;
    const lift = phone ? 54 * (1 - clamp((ms - 320) / 330) ** 2) : desktop;
    const inAir = phone
      ? 1 + 0.07 * ease(320, 650, ms)
      : 1 -
        0.05 * ease(1000, 1120, ms) +
        0.14 * ease(0, 0.3, t) -
        0.06 * ease(0.5, 0.75, t) +
        0.04 * ease(0.8, 1, t);
    const stretch =
      landing < 0
        ? inAir
        : through(
            [
              [0, 0.88],
              [160, 1.03],
              [300, 1.045],
              [400, 0.98],
              [550, 1],
            ],
            landing
          );
    return {
      ...to,
      lift,
      stretch,
      contact: { ...to.contact, strength: ease(down - 60, down, ms) },
      yaw: phone ? 0 : -0.25 * (1 - ease(740, 1000, ms)),
      roll: phone ? 0 : -0.09 * (1 - ease(740, 1000, ms)),
      excitement: through(
        [
          [0, 0.3],
          [down - 450, 0.75],
          [down + 190, 0.15],
          [down + 600, 0],
        ],
        ms
      ),
      gaze: 1 - ease(800, 980, landing),
      gazeY: -0.8 * ease(300, 520, landing),
    };
  }),
});

// ---- Which way ------------------------------------------------------------------------------------

/** Near enough to where he stands that there is nowhere to go, in px. */
const here = 2;

export const entersRoom = (from: string, to: string) =>
  from === "welcome" && (to === "guide" || to === "talk");

/**
 * He changes a card with a snap of his fingers (snap.ts), where he stands: he looks at the cards and
 * draws himself in as his hand comes up, springs off the ground on the snap, and lands beaming.
 */
const snapping: Move = {
  span: 1800,
  at: (from, to, ms) => {
    const { snap } = snapBeats;
    const air = clamp((ms - snap) / 360);
    const aloft = air < 1 ? Math.sin(Math.PI * air) : 0;
    return {
      ...to,
      lift: to.size * 0.17 * aloft,
      stretch: through(
        [
          [0, from.stretch],
          [220, 0.95],
          [snap - 30, 0.85],
          [snap + 70, 1.15],
          [snap + 330, 1.04],
          [snap + 420, 0.9],
          [snap + 560, 1.03],
          [snap + 680, 1],
        ],
        ms
      ),
      lean: through(
        [
          [0, from.lean],
          [snap - 40, 5],
          [snap + 90, -8],
          [snap + 420, 0],
        ],
        ms
      ),
      gazeX: -1,
      gazeY: 0.7,
      gaze: through(
        [
          [0, 0],
          [200, 1],
          [1400, 1],
          [1750, 0],
        ],
        ms
      ),
      excitement: through(
        [
          [0, from.excitement],
          [snap - 60, 0.15],
          [snap + 60, 1],
          [1200, 0.5],
          [1600, 0],
        ],
        ms
      ),
      smile: through(
        [
          [0, from.smile],
          [snap, 0.25],
          [snap + 90, 1],
          [1500, 1],
          [1780, to.smile],
        ],
        ms
      ),
      contact: {
        ...to.contact,
        strength: 1 - 0.65 * aloft,
      },
    };
  },
};

/**
 * How he gets from the place `was` to the place `id`, or null when he stands there already (the
 * guide hands him to the conversation where he is). Interrupted on his way he hops on from there.
 */
export const moveFor = (
  was: { id: string; pose: Pose; moving: boolean },
  id: string,
  to: Pose
): Move | null => {
  const from = was.pose;
  // This move also runs the letter clock, even when both spots coincide.
  if (entersRoom(was.id, id)) {
    return enter;
  }
  // He snaps his fingers where he stands in the summary, and stands there again.
  if (id === "snap") {
    return snapping;
  }
  if (was.id === "snap" && id === "summary") {
    return null;
  }
  if (id === "summary") {
    return toCorner;
  }
  if (was.moving) {
    return hop(hopSpan(from, to));
  }
  if (
    Math.hypot(to.x - from.x, to.ground - from.ground) < here &&
    Math.abs(to.size - from.size) < here
  ) {
    return null;
  }
  switch (`${was.id} ${id}`) {
    case "home welcome": {
      return hop(720);
    }
    case "summary thanks": {
      return celebrate;
    }
    default: {
      return hop(hopSpan(from, to));
    }
  }
};
