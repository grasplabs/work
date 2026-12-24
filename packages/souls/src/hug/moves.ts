// Stephen's hug, who is where when: he opens his arms, sweeps everyone in the line together, squeezes
// them, and they all go back to where they stood. In seconds, the stage's own px, and radians clockwise.
import type { SoulName } from "../drawing/build.ts";
import { smooth } from "../drawing/ease.ts";
import type { FeelingName } from "../drawing/feeling.ts";
import { mix } from "../drawing/numbers.ts";
import type { Pair } from "../drawing/numbers.ts";

const { abs, cos, exp, max, min, sin, sqrt } = Math;

/** One who stands in the line: the middle of its feet, and how large it is as it is drawn. */
export interface Hugger {
  soul: SoulName;
  x: number;
  y: number;
  w: number;
  h: number;
}
/** What the arms of one who is hugged do. */
export interface Cue {
  gesture: "cheer" | "clasp" | "fling" | "wave";
  hands: "both" | "left" | "right";
}
/** How one of them stands, from where it stood. */
export interface Move {
  x: number;
  y: number;
  bank: number;
  sx: number;
  sy: number;
  lean: number;
  roll: number;
  lookX: number;
  lookY: number;
  gazeX: number;
  gazeY: number;
  /** How open its eyes are. */
  open: number;
  feeling: FeelingName;
  /** How much of that. */
  much: number;
  cue: Cue | undefined;
  /** Who stands before whom. */
  depth: number;
}
/** One of his arms, as far out as it goes. */
export interface Reach {
  shoulder: Pair;
  elbow: Pair;
  wrist: Pair;
  hand: { angle: number; open: number; curl: number };
  /** How much of it is before the others, from the hand on. */
  front: number;
}
interface Frame {
  /** In the line's order. */
  moves: Move[];
  /** The left one first. */
  arms: [Reach, Reach];
}

/** Up from `a` to `b`, there until `c`, and back by `d`. */
const pulse = (t: number, a: number, b: number, c: number, d: number): number =>
  smooth(a, b, t) * (1 - smooth(c, d, t));
const ramp = (x: number, r: number): number => {
  if (x <= 0) {
    return 0;
  }
  return x < r ? (x * x * (2 * r - x)) / (r * r) : x;
};
/** `x`, and never less than `limit`, without an edge. */
const above = (x: number, limit: number): number => {
  const gap = x - limit;
  if (gap >= 2) {
    return x;
  }
  return limit + (gap <= -2 ? 0 : (gap + 2) ** 2 / 8);
};
/** What is left of a landing. */
const recoils = (t: number): number =>
  pulse(t, 0, 0.06, 0.36, 0.56) * sin(23 * t) * exp(-5 * max(0, t));

/** How springy each is as it is pulled in, where that isn't left to chance. */
const SPRINGS: Partial<Record<SoulName, number>> = {
  veil: 1.26,
  bud: 1,
  puff: 1,
  peach: 0.62,
  kite: 0.46,
  reed: 0.46,
};
/** These throw out one arm only. */
const STIFF: ReadonlySet<SoulName> = new Set(["kite", "reed"]);

/** One who is hugged, and what is its own in that. */
interface Friend extends Hugger {
  /** Who it is in the line. */
  who: Hugger;
  /** Half as wide it is. */
  r: number;
  /** How far from him it stands, and is held. */
  home: number;
  slot: number;
  /** It is held behind the others, and higher. */
  high: boolean;
  spring: number;
  stiff: boolean;
  delay: number;
  /** When it goes back, and is there. */
  start: number;
  end: number;
  /** The room between it and those nearer him, taken up before it is reached. */
  gap: number;
  /** It sees it coming, it cheers at, it pops out between the arms, it stays longest. */
  notices: boolean;
  joy: number;
  pops: boolean;
  late: boolean;
  depth: number;
}
interface Side {
  sign: -1 | 1;
  friends: Friend[];
  /** How far that side goes, and how far it is swept. */
  reach: number;
  travel: number;
}
/** What he does at a moment, as far as the others go by it. */
interface Pull {
  t: number;
  slam: number;
  tight: number;
  sway: number;
}

const between = (feeling: FeelingName, much: number) =>
  much > 0 ? { feeling, much } : undefined;

const pullAt = (t: number): Pull => ({
  t,
  slam:
    pulse(t, 2.015, 2.155, 2.17, 2.39) - 0.46 * pulse(t, 2.17, 2.35, 2.37, 2.6),
  tight: pulse(t, 3.43, 3.69, 3.78, 4.12),
  sway: pulse(t, 2.39, 2.98, 3, 3.56) - 0.94 * pulse(t, 3, 3.59, 3.66, 4.28),
});

/** Where a friend is on its way in, held, and back: what the rest of how it stands goes by. */
const wayOf = (
  { r, gap, delay, start, end, joy, pops, notices }: Friend,
  { sign, travel }: Side,
  { t }: Pull
) => {
  const u = t - (sign > 0 ? 0.037 : 0);
  const moved = ramp(travel * smooth(1.32, 2.11, u) - gap, min(22, r * 0.45));
  const caught = smooth(0, max(1, min(62, travel - gap)), moved);
  const fold = caught * smooth(1.68, 2.096, u);
  const back = smooth(start, end, t);
  const skid = caught * (1 - smooth(1.89, 2.13, u));
  const pop = pops ? pulse(t, 3.58, 3.8, 3.84, 4.1) : 0;
  return {
    moved,
    caught,
    fold,
    back,
    bind: fold * (1 - back),
    glide: pulse(t, end - 0.17, end + 0.045, end + 0.05, end + 0.34),
    recoil: recoils(t - end + 0.04),
    skid,
    trail: skid * smooth(1.54 + delay, 1.9 + delay, t),
    surprise: caught * (1 - smooth(joy, joy + 0.19, t)),
    notice: notices ? pulse(t, 0.85 + delay, 1.13 + delay, 1.3, 1.6) : 0,
    pop,
    happy: pulse(t, joy, joy + 0.19, end - 0.12, end + 0.29) * (1 - pop),
    fly: pulse(t, start, start + 0.31, start + 0.34, end),
    impact: pulse(t, end - 0.1, end + 0.025, end + 0.04, end + 0.22),
  };
};
type Way = ReturnType<typeof wayOf>;

/** What it feels then. */
const feltBy = ({ pop, happy, surprise, notice }: Way) => {
  if (pop > 0.5) {
    return { feeling: "surprised", much: smooth(0.5, 1, pop) } as const;
  }
  if (happy > surprise) {
    return {
      feeling: "happy",
      much: smooth(0, 1, happy - surprise) * (1 - smooth(0, 0.5, pop)),
    } as const;
  }
  const startled = smooth(0, 1, surprise - happy);
  return {
    feeling: surprise + notice > 0 ? "surprised" : "calm",
    much: startled + notice * (1 - startled),
  } as const;
};
/** What its arms do. */
const cueOf = (
  { stiff, delay, start, late }: Friend,
  { caught, fly }: Way,
  sign: -1 | 1,
  t: number
): Cue | undefined => {
  if (caught * (1 - smooth(1.82 + delay, 2.12 + delay, t)) > 0) {
    const one = sign < 0 ? "left" : "right";
    return { gesture: "fling", hands: stiff ? one : "both" };
  }
  if (pulse(t, 2.32 + delay, 2.66 + delay, start - 0.15, start) > 0) {
    return { gesture: "clasp", hands: "both" };
  }
  if (fly > 0) {
    return late
      ? { gesture: "wave", hands: "right" }
      : { gesture: "cheer", hands: "both" };
  }
  return undefined;
};

/** The hug of `line`, one of them Stephen: how it is at each moment of its `seconds`. */
export const createMoves = (line: readonly Hugger[], stephen: Hugger) => {
  const { x: cx, y: floor, w: width, h: height } = stephen;
  const others = line
    .filter((each) => each !== stephen)
    .toSorted((a, b) => a.x - b.x);
  const count = others.length;
  const alone = count === 1;
  const dense = count > 6;
  const unit = width / 200;
  let seed = 12;
  const chance = (): number => {
    seed = (seed * 1_664_525 + 1_013_904_223) % 4_294_967_296;
    return seed / 4_294_967_296;
  };

  const off = ({ x }: Hugger) => abs(x - cx);
  const [first = stephen] = others;
  const [nearest = stephen] = others
    .toReversed()
    .toSorted((a, b) => off(a) - off(b));
  const shy = others.find(({ soul }) => soul === "peach");
  const last =
    shy !== undefined && off(shy) <= off(nearest) + 1 ? shy : nearest;

  const sideOf = (sign: -1 | 1): Side => {
    const row = others.filter(({ x }) => (x < cx ? -1 : 1) === sign);
    if (sign < 0) {
      row.reverse();
    }
    let taken = 0;
    const friends = row.map((each, i): Friend => {
      const r = each.w / 2;
      const nth = others.indexOf(each);
      const late = each === last;
      const spring =
        SPRINGS[each.soul] ?? 0.58 + 0.4 * chance() + 0.18 * chance();
      const high = i % 2 === (dense ? 0 : 1);
      const span = dense ? 0.55 : 0.77;
      const beside = dense ? 1.04 : 1.09;
      const slot = alone ? 0 : taken + r * (i === 0 ? beside : span);
      taken = slot + r * span;
      const delay = 0.047 * chance() + (sign === 1 ? 0.036 : 0);
      const start = 4.22 + delay + (late ? 0.38 : 0.026 * (row.length - i - 1));
      return {
        ...each,
        who: each,
        r,
        home: off(each),
        slot,
        high,
        spring,
        stiff: STIFF.has(each.soul),
        delay,
        start,
        end: start + (late ? 0.66 : 0.76 + 0.09 * chance()),
        gap: 0,
        notices: i === row.length - 1 || alone,
        joy: 2.48 + (0.65 * (nth + chance() * 0.6)) / count,
        pops: each === first,
        late,
        depth: (high ? 1 : count + 1) + nth,
      };
    });
    let gap = 0;
    for (const [i, friend] of [...friends.entries()].toReversed()) {
      const outer = friends[i + 1];
      if (outer !== undefined) {
        gap += max(0, outer.home - friend.home - (friend.r + outer.r));
        friend.gap = gap;
      }
    }
    const [nearestOne] = friends;
    const edge = friends.at(-1);
    return {
      sign,
      friends,
      reach: edge === undefined ? width * 0.81 : edge.home + edge.r,
      travel:
        nearestOne === undefined ? 0 : gap + nearestOne.home - nearestOne.slot,
    };
  };
  const sides = [sideOf(-1), sideOf(1)] as const;

  /** Stephen himself. */
  const his = ({ t, slam, tight, sway }: Pull): Move => {
    const dip = pulse(t, 0.34, 0.61, 0.63, 0.94);
    const chest = pulse(t, 0.61, 1.08, 1.32, 1.98);
    const holds = pulse(t, 1.74, 2.11, 4.21, 4.63);
    const sigh = pulse(t, 5.15, 5.48, 5.55, 5.99);
    const peek =
      pulse(t, 0.17, 0.34, 0.36, 0.57) - pulse(t, 0, 0.14, 0.18, 0.34);
    const smile =
      pulse(t, 2.33, 2.59, 4.41, 4.85) + pulse(t, 5.14, 5.42, 5.57, 5.9);
    const sy =
      1 -
      0.105 * dip +
      0.089 * chest -
      0.094 * slam -
      0.033 * tight +
      (dense ? 0.1 : 0.037) * holds -
      0.05 * sigh +
      0.032 * pulse(t, 4.14, 4.52, 5, 5.45);
    const felt =
      between("happy", smile) ??
      between("proud", chest) ??
      between("curious", peek * peek);
    return {
      x: -6 * unit * sway,
      y: 0,
      bank:
        0.046 * peek -
        0.103 * sway +
        (alone ? 0.136 * pulse(t, 3.47, 3.8, 3.87, 4.23) : 0),
      sx: 1 / sy,
      sy,
      lean: -0.04 * sway,
      roll: 0.16 * peek + 0.082 * sway - 0.14 * holds - 0.084 * sigh,
      lookX: 0.94 * peek - 0.22 * holds,
      lookY: 0.65 * chest - 0.71 * holds - 0.48 * sigh,
      gazeX: pulse(t, 0.135, 0.26, 0.38, 0.54) - pulse(t, 0, 0.085, 0.15, 0.28),
      gazeY: 0.53 * chest - 0.7 * holds,
      open:
        1 -
        smile -
        0.88 * pulse(t, 0.38, 0.45, 0.46, 0.54) -
        0.94 * pulse(t, 2.04, 2.13, 2.18, 2.32),
      feeling: "calm",
      much: 0,
      ...felt,
      cue: undefined,
      depth: 0,
    };
  };

  /** How tall it is: it gives way as it is held. */
  const tallness = (
    { high }: Friend,
    { bind, skid, caught, fly, impact, recoil, pop }: Way,
    squash: number
  ): number => {
    let give = high ? 0.02 : 0.097;
    if (dense) {
      give = 0.025;
    } else if (!high && alone) {
      give = 0.17;
    }
    return (
      1 -
      give * bind -
      0.084 * squash * bind +
      0.062 * skid +
      0.047 * caught * (1 - caught) * 4 +
      0.07 * fly -
      0.085 * impact +
      0.037 * recoil +
      0.068 * pop
    );
  };
  /** How far it is lifted off the floor. */
  const heightOf = (
    { r, h, high, spring }: Friend,
    { bind, skid, fly, pop }: Way,
    tight: number
  ): number => {
    let lift = (high ? 0.081 : 0.027) * h;
    if (dense) {
      lift = unit * (high ? 174 : 133) - (h - r) * 0.975;
    } else if (alone) {
      lift = 0;
    }
    return (
      -lift * bind -
      r *
        ((alone ? 0 : 0.22) * skid * spring +
          0.83 * fly * spring +
          (alone ? 0.29 : 0.82) * pop +
          (alone ? 0 : 0.17) * tight * bind)
    );
  };
  /** One side of the line, and how far out and how high its last one is: what his arm goes round. */
  const sideAt = (side: Side, pull: Pull) => {
    const { sign, friends, reach } = side;
    const { t, slam, tight, sway } = pull;
    const squash = slam + 0.48 * tight;
    const moves = new Map<Hugger, Move>();
    const packed: { radial: number; radius: number; depth: number }[] = [];
    let rim = reach;
    let rimY = floor - height * 0.4;
    for (const [i, friend] of friends.entries()) {
      const { r, h, slot, home, spring, high, end, delay } = friend;
      const way = wayOf(friend, side, pull);
      const { moved, fold, back, bind, glide, recoil, skid, trail } = way;
      const { surprise, notice, pop, happy, fly } = way;
      const sy = tallness(friend, way, squash);
      const sx = 1 / sy;
      const pack =
        slot * (1 + 0.109 * slam - 0.04 * tight) +
        (alone ? pop * 32 * unit : 0);
      let radial =
        mix(mix(home - moved, pack, fold), home, back) +
        glide * spring * r * 0.41;
      // The rows behind and before part in depth as the line folds up.
      const depth = (high ? -1 : 1) * 0.44 * r * sx * 2 * bind;
      if (!alone) {
        radial = above(radial, min(home, r * sx - 1));
      }
      for (const other of packed) {
        const span = r * sx + other.radius;
        const apart = depth - other.depth;
        radial = above(
          radial,
          other.radial + sqrt(span * span - apart * apart) - 2
        );
      }
      packed.push({ radial, radius: r * sx, depth });
      const axis = cx + sign * radial - 23 * unit * sway * bind;
      const bank =
        sign *
          (spring * (0.19 * skid - 0.33 * trail) -
            (high ? 0.142 : 0.047) * bind +
            0.155 * spring * fly -
            0.146 * recoil * spring) -
        0.084 * sway * bind;
      const y = heightOf(friend, way, tight);
      const head = h - r;
      const blink = pulse(
        t,
        2.03 + delay,
        2.12 + delay,
        2.17 + delay,
        2.34 + delay
      );
      moves.set(friend.who, {
        x: axis - friend.x - sin(bank) * head * sy,
        y,
        bank,
        sx,
        sy,
        lean: -sign * 0.15 * skid,
        roll:
          sign *
          (0.2 * skid +
            0.17 * trail -
            0.115 * bind +
            0.205 * recoil * spring -
            0.12 * notice),
        lookX: sign * (0.64 * notice - 0.57 * surprise - 0.21 * happy),
        lookY: 0.91 * notice + 0.45 * pop - 0.37 * happy,
        gazeX: sign * (0.73 * notice - 0.82 * surprise - 0.56 * glide),
        gazeY: 0.94 * notice + 0.63 * pop,
        open:
          (1 - blink) *
          (1 - happy) *
          (1 - pulse(t, end + 0.03, end + 0.11, end + 0.13, end + 0.23)),
        ...feltBy(way),
        cue: cueOf(friend, way, sign, t),
        depth: friend.depth,
      });
      if (i === friends.length - 1) {
        rim = sign * (axis - cx) + r * sx;
        rimY = floor + y - head * sy * cos(bank) + r * sy;
      }
    }
    // With one alone, his other arm goes round it as well.
    if (friends.length === 0 && alone) {
      const puff = pulse(t, 3.58, 3.8, 3.84, 4.1);
      rim = mix(
        reach,
        first.w / (2 * (1 - 0.17 - 0.084 * squash + 0.068 * puff)) -
          sign * 23 * sway * unit -
          32 * unit * puff,
        pulse(t, 1.74, 2.11, 4.21, 4.63)
      );
      rimY = floor - height * 0.35;
    }
    return { moves, rim, rimY };
  };

  /** His arm on that side, wide open and then round everyone there. */
  const armAt = (
    { sign, reach }: Side,
    { t, slam, tight, sway }: Pull,
    { x, bank, sx, sy }: Move,
    { rim, rimY }: { rim: number; rimY: number }
  ): Reach => {
    const u = t - (sign > 0 ? 0.037 : 0);
    const grow = pulse(u, 0.55, 0.97, 4.91, 5.52);
    const spread = pulse(u, 0.61, 1.14, 4.8, 5.42);
    const wrap = pulse(u, 1.13, 1.32, 4.21, 4.76);
    const close = pulse(u, 1.51, 2.08, 4.12, 4.61);
    const bend = pulse(u, 0.76, 1.17, 4.72, 5.29);
    // Wide open the elbow hangs halfway, a little low; it goes outside round everyone as he closes.
    const around = pulse(u, 1.18, 1.72, 4.1, 4.62);
    const thick = 30 * unit * grow;
    const low = dense || alone;
    const shoulderX = cx + x + sign * 0.38 * width * sx + bank * 0.51 * height;
    const shoulderY = floor - 0.506 * height * sy + sign * bank * 0.38 * width;
    const outside = mix(
      reach + thick + 14 * unit,
      rim + thick - 2 * unit,
      wrap
    );
    const halfway = 0.38 * width + 0.5 * (reach - 0.38 * width);
    const held = dense ? 76 - 8 * sign + 3 * tight : 94 - 8 * sign + 12 * tight;
    const out = pulse(u, 0.685, 1.165, 4.76, 5.34);
    const raise = pulse(u, 0.79, 1.14, 4.74, 5.22);
    const curl = 0.13 * grow + 0.54 * close + 0.24 * tight + 0.08 * slam;
    return {
      shoulder: [shoulderX, shoulderY],
      elbow: [
        mix(shoulderX, cx + sign * mix(halfway, outside, around), spread),
        mix(
          shoulderY + grow * unit * 63 - bend * unit * 34,
          mix(rimY + 28 * unit, floor - held * unit, close),
          around
        ),
      ],
      wrist: [
        mix(
          mix(
            mix(shoulderX, cx + sign * (reach + 17 * unit), out),
            cx + sign * (rim + thick * 0.38),
            wrap
          ),
          cx - 23 * sway * unit + sign * (48 - 22 * tight + 8 * slam) * unit,
          close
        ),
        mix(
          shoulderY + 65 * unit * grow - 139 * unit * raise,
          floor -
            ((low ? 57 : 74) - 12 * sign + (low ? 4 : 14) * tight - 8 * slam) *
              unit,
          wrap
        ),
      ],
      hand: {
        angle:
          1.04 -
          2.23 * bend -
          1.97 * pulse(u, 1.29, 1.6, 4.21, 4.58) -
          0.15 * sign * close,
        open: grow * (1 - 0.64 * close),
        curl,
      },
      front: 1 - 0.5 * pulse(u, 1.16, 1.31, 4.59, 4.74),
    };
  };

  return {
    seconds: 6,
    at: (time: number): Frame => {
      const pull = pullAt(max(0, min(6, time)));
      const he = his(pull);
      const [left, right] = [
        sideAt(sides[0], pull),
        sideAt(sides[1], pull),
      ] as const;
      return {
        moves: line.map(
          (each) => left.moves.get(each) ?? right.moves.get(each) ?? he
        ),
        arms: [
          armAt(sides[0], pull, he, left),
          armAt(sides[1], pull, he, right),
        ],
      };
    },
  };
};
