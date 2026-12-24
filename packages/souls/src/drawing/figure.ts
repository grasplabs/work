// A Soul as a whole figure: it breathes, shifts its weight, looks about, and now and then waves.
import { clasp, createArm, wave } from "./arm.ts";
import type { ArmPose, Gesture } from "./arm.ts";
import type { Bearing, Face } from "./clock.ts";
import { bell, hold } from "./ease.ts";
import { createFeeling } from "./feeling.ts";
import type { FeelingName } from "./feeling.ts";
import type { Numbers } from "./head.ts";
import type { Four, Pair, Rgb } from "./numbers.ts";
import { pace } from "./pace.ts";
import { createPlayer, motionless } from "./player.ts";
import type { Player, SoulDesign } from "./player.ts";
import { ask, leave, room, stampSlim } from "./sheet.ts";
import type { Drawn, Turn } from "./sheet.ts";
import { tempers } from "./temper.ts";

const { abs, exp, max, min, round, sin, sqrt } = Math;
/** Where it stands, from the top of its square. */
export const FOOT = 474 / 512;
/** Narrower than this, in px, it is small. */
const SMALL = 120;

/**
 * How many pixels it is drawn in each way, seen `wide` px wide: `most` at most. Always as sharp
 * as for a 2x screen, whatever this one is: drawn smaller, the crisp edge ate the head.
 */
const pixelsOf = (wide: number, most: number): number =>
  round(min(most, max(480, round((wide * 2) / 16) * 16)) * pace.quality);
/** How many its canvas has each way, `wide` px wide on the page, drawn in `px`. */
export const canvasSize = (
  wide: number,
  px: number = pixelsOf(wide, 760)
): number =>
  // Left to the browser, one drawn many times larger than it is shown gets a pattern of dots.
  wide > 0 && wide < SMALL
    ? min(px, round(wide * max(2, devicePixelRatio)))
    : px;

/** How it stands, for one frame. */
export interface Pose {
  x: number;
  y: number;
  sx: number;
  sy: number;
  bank: number;
  lookX: number;
  lookY: number;
  gazeX: number;
  roll: number;
  /** How open its left eye is, and its right. */
  openL: number;
  openR: number;
  lean: number;
  /** How far it is a ball. */
  ball: number;
}
const standing = (): Pose => ({
  x: 0,
  y: 0,
  sx: 1,
  sy: 1,
  bank: 0,
  lookX: 0,
  lookY: 0,
  gazeX: 0,
  roll: 0,
  openL: 1,
  openR: 1,
  lean: 0,
  ball: 0,
});
type ActName = "clasp" | "look" | "nod" | "wave";
interface Act {
  seconds: number;
  /** What it does to the pose at `t`: how fast it waves, and to which side it goes. */
  run: (pose: Pose, t: number, ways: { beat: number; side: number }) => void;
  /** What its arms do, and from when. */
  arms?: { at: number; play: Gesture };
  feeling?: Bearing;
}

export const acts: Record<ActName, Act> = {
  wave: {
    seconds: 2.5,
    run: (p, t, { beat }) => {
      const on = hold(t, 0.1, 0.56, 1.62, 2.35);
      const b = sin((t - 0.36) * beat) * hold(t, 0.3, 0.5, 1.4, 1.72);
      p.roll -= 0.085 * on + 0.03 * b;
      p.lean += -0.012 * on + 0.006 * b;
      p.bank += -0.018 * on + 0.008 * b;
      p.sy *= 1 + 0.018 * on;
      p.lookX += 0.06 * on;
      p.lookY += 0.05 * on;
    },
    arms: { at: 0.02, play: wave },
    feeling: "happy",
  },
  look: {
    seconds: 2.1,
    run: (p, t, { side }) => {
      const a = hold(t, 0.1, 0.5, 1.5, 2);
      p.gazeX += side * 0.8 * hold(t, 0, 0.1, 1.4, 1.55);
      p.lookX += side * 0.62 * a;
      p.roll += side * 0.06 * a;
      p.bank += side * 0.012 * a;
      p.lean += side * 0.01 * a;
    },
  },
  nod: {
    seconds: 1.3,
    run: (p, t) => {
      const n = bell(t - 0.36, 0.14) - 0.4 * bell(t - 0.66, 0.16);
      p.lookY -= 0.42 * n;
      p.sy *= 1 - 0.022 * n;
      p.sx *= 1 + 0.012 * n;
    },
  },
  clasp: {
    seconds: 2.4,
    run: (p, t, { side }) => {
      const a = hold(t, 0.1, 0.5, 1.7, 2.3);
      p.roll += side * 0.1 * a;
      p.lookY += 0.12 * a;
      p.sy *= 1 - 0.015 * a;
    },
    arms: { at: 0, play: clasp },
    feeling: "shy",
  },
};
const ORDER = ["wave", "look", "nod", "look", "clasp", "look"] as const;

/** What an entrance has of the figure it brings in. */
export interface Body {
  /** Its arms, the left one first. */
  arms: readonly [
    play: (gesture: Gesture) => void,
    play: (gesture: Gesture) => void,
  ];
  /** Feels something, `much` of it, and shows it as `face`. The light that gives. */
  feel: (name: FeelingName, much: number, face: Bearing | Face) => Rgb;
}
/** An arm that lies along its side: its joints and how thick it is, in a square of 512. */
interface Lies {
  shoulder: Pair;
  elbow: Pair;
  wrist: Pair;
  thick: number;
}
/** What there is of its arms while they lie along its sides, as Stephen's do. */
export interface Lying {
  /** The left one first. */
  arms: readonly [Lies, Lies];
  /** Its three colours now, from the deepest to the lightest. */
  tones: readonly Rgb[];
  /** The figure as it is drawn, whose colours they wear. */
  from: Drawn;
}
/** How a figure comes in on a stage (arrival/arrival.ts) or takes part in the hug (hug/hug.ts), in place of its own acts. */
export interface Entrance {
  /** How many times as large as it stands it is seen at most. */
  near: number;
  /** Whether what it is drawn with is there. */
  ready: () => boolean;
  /** Poses it, `seconds` on: how many of them count, or null once it is over. */
  step: (seconds: number, pose: Pose, body: Body) => number | null;
  /** Changes the numbers it is drawn by. */
  paint: (u: Numbers, pose: Pose) => void;
  /** Puts what was drawn in its place, where that isn't where it stands. */
  show?: (canvas: HTMLCanvasElement, pose: Pose) => void;
  /** Draws its own arms, off its sides. How far: it is that much slimmer. */
  arms?: (lying: Lying, pose: Pose) => number;
}

/** A figure at work: `mountFigure` makes one. */
export interface Figure {
  /** It has been drawn. */
  readonly drawn: boolean;
  /** The act under way. */
  readonly act: ActName | null;
  /** It is drawn, and at ease: nothing plays, it looks at nobody and its eyes are open, or it sleeps. */
  readonly settled: boolean;
  wave: () => void;
  /** Has it come in so; undefined: it stands there at once. */
  enter: (entrance: Entrance | undefined) => void;
  /** Looks that way, from -1 to 1 each, as much as `on` says. */
  look: (x: number, y: number, on: number) => void;
  step: (seconds: number) => void;
  stop: () => void;
}

/** `asleep`: its eyes are shut, and it only breathes. */
export const mountFigure = (
  canvas: HTMLCanvasElement,
  design: SoulDesign,
  { seed = 1, asleep = false }: { seed?: number; asleep?: boolean } = {}
): Figure => {
  const { arms: ways, beat, strength } = tempers[design.soul].figure;
  const left = createArm(-1, ways);
  const right = createArm(1, ways);
  const paper = canvas.getContext("2d");
  let player: Player | undefined;
  const feels = createFeeling({ tint: design.colours, strength });
  const feel: Body["feel"] = (name, much, face) => {
    feels.feel(name, much);
    player?.feel(face);
    return feels.air();
  };
  const body: Body = { arms: [left.play, right.play], feel };
  let random = (seed * 48_271) % 2_147_483_647;
  const chance = () => {
    random = (random * 16_807) % 2_147_483_647;
    return random / 2_147_483_647;
  };
  let p: Pose = standing();
  let limbs: readonly [ArmPose, ArmPose] = [left.step(0), right.step(0)];
  let t = 0;
  let act: ActName | null = null;
  let from = 0;
  let cue: Act["arms"];
  let side = 1;
  let until = asleep ? Infinity : 0.8 + seed * 1.3;
  let count = seed;
  /** Since when no act is under way. */
  let eased = -1;
  let drawn = false;
  let wide = 0;
  let want = { x: 0, y: 0, on: 0 };
  let entrance: Entrance | undefined;
  const near = { x: 0, y: 0 };

  const pose = (u: Numbers) => {
    const [yaw, pitch, roll] = u.uTurn;
    u.uTurn = [yaw, pitch, roll + p.roll];
    u.uOpen = [p.openL, p.openR];
    u.uGaze = [u.uGaze[0] + p.gazeX * 0.035, u.uGaze[1]];
    u.uSway += p.lean;
    if (asleep) {
      // Shut, an eye is a line wider than it was: on a narrow head the two stay apart.
      const [out, , halfWide, halfTall] = u.uEye;
      const line = 1.2 * sqrt(halfWide * halfTall) * u.uEyeSize;
      u.uEyeSize *= min(1, (0.68 * out) / line);
    }
    feels.paint(u);
    entrance?.paint(u, p);
  };
  const ease = () => {
    act = null;
    eased = t;
    until = t + 1.8 + chance() * 2.8;
  };
  const start = (name: ActName) => {
    const { arms, feeling } = acts[name];
    act = name;
    from = t;
    side = chance() < 0.5 ? -1 : 1;
    cue = arms;
    if (feeling !== undefined) {
      feel(feeling, 0.7, feeling);
    }
  };
  /** What the act under way does to it now. */
  const perform = (name: ActName) => {
    const { seconds, run, feeling } = acts[name];
    const u = t - from;
    run(p, u, { beat, side });
    if (cue !== undefined && u >= cue.at) {
      if (cue.play !== wave) {
        left.play(cue.play);
      }
      right.play(cue.play);
      cue = undefined;
    }
    if (u >= seconds) {
      if (feeling !== undefined) {
        feel("calm", 1, "calm");
      }
      ease();
    }
  };
  /** What it does by itself, act or no act. */
  const live = (dt: number) => {
    // A ball does none of it.
    const own = 1 - p.ball;
    const breath = own * sin(t * 1.7 + seed);
    const weight = own * sin(t * 0.62 + seed * 2);
    p.sy *= 1 + 0.011 * breath;
    p.sx *= 1 - 0.007 * breath;
    p.bank += 0.012 * weight;
    p.x += 4 * weight;
    if (asleep) {
      p.openL = 0.04;
      p.openR = 0.04;
      p.lookY -= 0.3;
      return;
    }
    p.roll += 0.022 * own * sin(t * 0.9 + seed);
    p.lookX += 0.1 * own * sin(t * 0.47 + seed);
    if (entrance === undefined) {
      const open = 1 - exp(-((((t + seed * 1.1) % 4.6) - 4.1) ** 2) / 0.003);
      p.openL *= open;
      p.openR *= open;
    }
    const k = 1 - exp(-dt * 8);
    // While it comes in it looks where that takes it.
    const on = entrance === undefined ? want.on : 0;
    near.x += (want.x * on - near.x) * k;
    near.y += (want.y * on - near.y) * k;
    p.lookX += near.x * 0.7;
    p.lookY -= near.y * 0.4;
    p.gazeX += near.x * 0.5;
    p.roll += near.x * 0.05;
  };

  /** With its arms off its sides it is drawn aside first, and slimmer from there: how much, and round what. */
  let apart = 0;
  let trunk: Four = [0, 0, 0, 0];
  const aside: Drawn = {
    px: 0,
    box: [0, 0, 0, 0],
    at: { x: 0, y: 0 },
    draw: () => {
      player?.drawFigure(aside.px, aside.box, feels.turned(), apart);
    },
  };
  // Its turn on the sheet (sheet.ts).
  const turn: Turn = {
    px: 0,
    box: [0, 0, 0, 0],
    at: { x: 0, y: 0 },
    raw: null,
    ready: () => player?.bodyReady() === true && entrance?.ready() !== false,
    measure: () => {
      turn.px =
        entrance === undefined
          ? pixelsOf(wide, 760)
          : pixelsOf(wide * entrance.near, 1536);
      turn.box =
        player?.measureFigure(turn.px, limbs, feels.tones()) ?? turn.box;
      ({ px: aside.px, box: aside.box } = turn);
    },
    draw: () => {
      if (turn.raw === null) {
        player?.drawFigure(turn.px, turn.box, feels.turned());
      } else {
        const [x, y, X, Y] = trunk;
        const k = turn.px / 512;
        stampSlim(aside, [x * k, y * k, X * k, Y * k], apart);
      }
    },
    show: (sheet, x, y) => {
      const { px, box } = turn;
      const [X, Y, w, h] = box;
      const f = wide / 512;
      if (paper === null) {
        return;
      }
      const shown = canvasSize(wide, px);
      const k = shown / px;
      if (canvas.width !== shown || canvas.height !== shown) {
        canvas.width = shown;
        canvas.height = shown;
      }
      paper.imageSmoothingQuality = "high";
      paper.globalCompositeOperation = "copy";
      paper.drawImage(sheet, x, y, w, h, X * k, Y * k, w * k, h * k);
      drawn = true;
      if (entrance?.show === undefined) {
        canvas.style.transformOrigin = `50% ${FOOT * 100}%`;
        canvas.style.transform = `translate(${p.x * f}px,${p.y * f}px) rotate(${p.bank}rad) scale(${p.sx},${p.sy})`;
      } else {
        entrance.show(canvas, p);
      }
    },
  };
  return {
    get drawn() {
      return drawn;
    },
    get act() {
      return act;
    },
    get settled() {
      const calm =
        asleep || (p.openL > 0.97 && abs(near.x) + abs(near.y) < 0.03);
      return (
        drawn &&
        entrance === undefined &&
        act === null &&
        t > 0.4 &&
        t - eased > 1.4 &&
        calm
      );
    },
    wave: () => {
      if (!asleep && entrance === undefined) {
        start("wave");
      }
    },
    enter: (next) => {
      if (entrance !== undefined || act !== null) {
        // Cut short, it would go on feeling what it did.
        feel("calm", 1, "calm");
      }
      entrance = next;
      ease();
    },
    look: (x, y, on) => {
      want = { x, y, on };
    },
    step: (dt) => {
      // A page full of them starts one after the other, a few a frame.
      if (player === undefined) {
        if (!motionless() && !room()) {
          return;
        }
        player = createPlayer(design, { aura: 0.27, spacing: 0.9, pose });
      }
      p = standing();
      const came = entrance?.step(dt, p, body);
      if (came === null) {
        entrance = undefined;
        ease();
      }
      const on = came ?? dt;
      t += on;
      if (entrance === undefined && act === null && t > until) {
        start(ORDER[count % ORDER.length] ?? "look");
        count += 1;
      }
      if (act !== null) {
        perform(act);
      }
      live(on);
      feels.step(on);
      feels.pose(p);
      if (entrance === undefined) {
        // The head stays in its square.
        p.y = max(p.y, -24);
      }
      limbs = [left.step(on), right.step(on)];
      wide = canvas.clientWidth;
      player.step(on, { x: p.lookX, y: p.lookY });
      turn.raw = null;
      if (entrance?.arms !== undefined) {
        const { arms, trunk: middle } = player.sides();
        trunk = middle;
        apart = entrance.arms({ arms, tones: feels.tones(), from: aside }, p);
        turn.raw = aside;
      }
      ask(turn);
    },
    stop: () => {
      leave(turn);
    },
  };
};
