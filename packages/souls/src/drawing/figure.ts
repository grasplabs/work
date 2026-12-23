// A Soul as a whole figure: it breathes, shifts its weight, looks about, and now and then waves.
import { createArm } from "./arm.ts";
import type { ArmPose, Gesture } from "./arm.ts";
import type { Bearing } from "./clock.ts";
import { bell, hold } from "./ease.ts";
import { createFeeling } from "./feeling.ts";
import type { Numbers } from "./head.ts";
import { pace } from "./pace.ts";
import { createPlayer, reduced } from "./player.ts";
import type { Player, SoulDesign } from "./player.ts";
import { ask, leave, room } from "./sheet.ts";
import type { Turn } from "./sheet.ts";
import { tempers } from "./temper.ts";

const { abs, exp, max, min, round, sin, sqrt } = Math;
/** Where it stands, from the top of its square. */
const FOOT = (474 / 512) * 100;

/** How it stands, for one frame. */
interface Pose {
  x: number;
  y: number;
  sx: number;
  sy: number;
  bank: number;
  lookX: number;
  lookY: number;
  gazeX: number;
  roll: number;
  open: number;
  lean: number;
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
  open: 1,
  lean: 0,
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

const acts: Record<ActName, Act> = {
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
    arms: { at: 0.02, play: "wave" },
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
    arms: { at: 0, play: "clasp" },
    feeling: "shy",
  },
};
const ORDER = ["wave", "look", "nod", "look", "clasp", "look"] as const;

/** A figure at work: `mountFigure` makes one. */
export interface Figure {
  /** The act under way. */
  readonly act: ActName | null;
  /** It is drawn, and at ease: nothing plays, it looks at nobody and its eyes are open, or it sleeps. */
  readonly settled: boolean;
  wave: () => void;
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
  canvas.style.transformOrigin = `50% ${FOOT}%`;
  let player: Player | undefined;
  const feels = createFeeling({ tint: design.colours, strength });
  const feel = (name: Bearing, much?: number) => {
    feels.feel(name, much);
    player?.feel(name);
  };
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
  const near = { x: 0, y: 0 };

  const pose = (u: Numbers) => {
    const [yaw, pitch, roll] = u.uTurn;
    u.uTurn = [yaw, pitch, roll + p.roll];
    u.uOpen = [p.open, p.open];
    u.uGaze = [u.uGaze[0] + p.gazeX * 0.035, u.uGaze[1]];
    u.uSway += p.lean;
    if (asleep) {
      // Shut, an eye is a line wider than it was: on a narrow head the two stay apart.
      const [out, , halfWide, halfTall] = u.uEye;
      const line = 1.2 * sqrt(halfWide * halfTall) * u.uEyeSize;
      u.uEyeSize *= min(1, (0.68 * out) / line);
    }
    feels.paint(u);
  };
  const start = (name: ActName) => {
    const { arms, feeling } = acts[name];
    act = name;
    from = t;
    side = chance() < 0.5 ? -1 : 1;
    cue = arms;
    if (feeling !== undefined) {
      feel(feeling, 0.7);
    }
  };
  /** What the act under way does to it now. */
  const perform = (name: ActName) => {
    const { seconds, run, feeling } = acts[name];
    const u = t - from;
    run(p, u, { beat, side });
    if (cue !== undefined && u >= cue.at) {
      if (cue.play !== "wave") {
        left.play(cue.play);
      }
      right.play(cue.play);
      cue = undefined;
    }
    if (u >= seconds) {
      if (feeling !== undefined) {
        feel("calm");
      }
      act = null;
      eased = t;
      until = t + 1.8 + chance() * 2.8;
    }
  };
  /** What it does by itself, act or no act. */
  const live = (dt: number) => {
    const breath = sin(t * 1.7 + seed);
    const weight = sin(t * 0.62 + seed * 2);
    p.sy *= 1 + 0.011 * breath;
    p.sx *= 1 - 0.007 * breath;
    p.bank += 0.012 * weight;
    p.x += 4 * weight;
    if (asleep) {
      p.open = 0.04;
      p.lookY -= 0.3;
      return;
    }
    p.roll += 0.022 * sin(t * 0.9 + seed);
    p.lookX += 0.1 * sin(t * 0.47 + seed);
    p.open = 1 - exp(-((((t + seed * 1.1) % 4.6) - 4.1) ** 2) / 0.003);
    const k = 1 - exp(-dt * 8);
    near.x += (want.x * want.on - near.x) * k;
    near.y += (want.y * want.on - near.y) * k;
    p.lookX += near.x * 0.7;
    p.lookY -= near.y * 0.4;
    p.gazeX += near.x * 0.5;
    p.roll += near.x * 0.05;
  };

  // Its turn on the sheet (sheet.ts). Always as sharp as for a 2x screen, whatever this one is: drawn
  // smaller, the crisp edge ate the head.
  const turn: Turn = {
    px: 0,
    box: [0, 0, 0, 0],
    at: { x: 0, y: 0 },
    raw: null,
    ready: () => player?.bodyReady() === true,
    measure: () => {
      turn.px = round(
        min(760, max(480, round((wide * 2) / 16) * 16)) * pace.quality
      );
      turn.box =
        player?.measureFigure(turn.px, limbs, feels.tones()) ?? turn.box;
    },
    draw: () => {
      player?.drawFigure(turn.px, turn.box, feels.turned());
    },
    show: (sheet, x, y) => {
      const { px, box } = turn;
      const [X, Y, w, h] = box;
      const f = wide / 512;
      if (paper === null) {
        return;
      }
      if (canvas.width !== px) {
        canvas.width = px;
        canvas.height = px;
      }
      paper.globalCompositeOperation = "copy";
      paper.drawImage(sheet, x, y, w, h, X, Y, w, h);
      drawn = true;
      canvas.style.transform = `translate(${p.x * f}px,${p.y * f}px) rotate(${p.bank}rad) scale(${p.sx},${p.sy})`;
    },
  };
  return {
    get act() {
      return act;
    },
    get settled() {
      const calm =
        asleep || (p.open > 0.97 && abs(near.x) + abs(near.y) < 0.03);
      return drawn && act === null && t > 0.4 && t - eased > 1.4 && calm;
    },
    wave: () => {
      if (!asleep) {
        start("wave");
      }
    },
    look: (x, y, on) => {
      want = { x, y, on };
    },
    step: (dt) => {
      // A page full of them starts one after the other, a few a frame.
      if (player === undefined) {
        if (!reduced() && !room()) {
          return;
        }
        player = createPlayer(design, { aura: 0.27, spacing: 0.9, pose });
      }
      t += dt;
      p = standing();
      if (act === null && t > until) {
        start(ORDER[count % ORDER.length] ?? "look");
        count += 1;
      }
      if (act !== null) {
        perform(act);
      }
      live(dt);
      feels.step(dt);
      feels.pose(p);
      // The head stays in its square.
      p.y = max(p.y, -24);
      limbs = [left.step(dt), right.step(dt)];
      wide = canvas.clientWidth;
      player.step(dt, { x: p.lookX, y: p.lookY });
      ask(turn);
    },
    stop: () => {
      leave(turn);
    },
  };
};
