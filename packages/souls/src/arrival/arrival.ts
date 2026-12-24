import type { HeadName } from "../drawing/build.ts";
import type { Bearing, Face } from "../drawing/clock.ts";
// A Soul arrives on its own page: the figure that stands there comes in as itself, once, followed by a
// camera. What is behind it and in the air round it the stage draws (`Scene`).
import { rise } from "../drawing/ease.ts";
import type { FeelingName } from "../drawing/feeling.ts";
import { FOOT } from "../drawing/figure.ts";
import type { Entrance, Pose } from "../drawing/figure.ts";
import type { Rgb } from "../drawing/numbers.ts";
import { rounds } from "../drawing/sheet.ts";
import { tempers } from "../drawing/temper.ts";
import type { Coming, Ways } from "./acts.ts";
import { asBall, ball } from "./ball.ts";
import { scores } from "./scores.ts";
import type { Key, Score } from "./scores.ts";

const { PI, ceil, exp, log, max, min, sin, tanh } = Math;

/** The room is this high in the units everything here is in, and the figure's square this wide. */
export const ROOM = 500;
const SQUARE = 560;
/** Where the floor is in it, and the middle of a ball on that floor, as a share of the square. */
const FLOOR = FOOT * SQUARE - 36;
const MIDDLE = 351 / 512;
/** How large the page has it stand, and how far down: soul-stage.tsx, `figure`. */
const STANDS = (1.06 * ROOM) / SQUARE;
const STOOD = 1.05 * ROOM - 1.06 * ROOM * (1 - FOOT);
/** The camera where the figure stands as it does on the page without one. */
const HOME = [FLOOR - (STOOD - ROOM / 2) / STANDS, STANDS] as const;

/** Every feeling's face, but none with larger eyes: those stay as large as they are. */
const faces: Record<FeelingName, Bearing | Face> = {
  calm: "calm",
  happy: "happy",
  shy: "shy",
  surprised: {
    eyeTilt: -25,
    headWide: 0.93,
    headTall: 1.15,
    shoulders: 0.9,
    sag: -0.05,
    lift: 0.03,
    nod: -0.06,
    lean: -0.03,
    furPace: 2.6,
    furLength: 0.3,
    furUp: 1,
    furOften: 1,
    flowX: 0,
    flowY: 3,
    pop: 1.6,
  },
  curious: {
    eyeTilt: -13,
    headTall: 1.04,
    shoulders: 0.97,
    lift: 0.01,
    nod: 0.03,
    roll: 0.24,
    lean: 0.04,
    furPace: 1.1,
    furLength: 0.35,
    flowX: 1.6,
    flowY: 0.3,
    swirl: 0.3,
    pop: 0.5,
  },
  proud: {
    eyeTilt: -19,
    lidBottom: 0.3,
    lidBottomLean: 0.2,
    headWide: 1.05,
    headTall: 0.98,
    shoulders: 1.02,
    chin: 0.25,
    sag: 0.012,
    nod: 0.04,
    roll: 0.06,
    furPace: 0.4,
    furLength: 0.9,
    flowX: 0.2,
    flowY: 0.7,
    swirl: 0.3,
    pop: -0.5,
  },
  unsure: {
    eyeTall: 0.96,
    eyeTilt: -21,
    lidTop: 0.7,
    lidTopLean: -0.3,
    headWide: 0.98,
    headTall: 0.98,
    shoulders: 0.94,
    chin: 0.1,
    sag: 0.02,
    lift: -0.01,
    nod: 0.03,
    roll: -0.09,
    furPace: 0.9,
    furLength: 0.22,
    flowX: -0.6,
    flowY: 0.2,
    swirl: 0.9,
    pop: -0.3,
  },
};
/** How much of a feeling the room takes on. */
const airs: Record<FeelingName, number> = {
  calm: 0,
  curious: 0.3,
  surprised: 0.4,
  happy: 0.7,
  proud: 0.6,
  shy: 0.25,
  unsure: 0.2,
};

interface Camera {
  y: number;
  near: number;
  roll: number;
}
// The camera runs through its keys and does not stop at them: a curve whose slope is only level where a
// direction turns.
const along = (
  keys: readonly Key[],
  t: number,
  of: (key: Key) => number
): number => {
  const at = (i: number) => keys[i]?.[0] ?? 0;
  const value = (i: number) => {
    const key = keys[i];
    return key === undefined ? 0 : of(key);
  };
  const end = keys.length - 1;
  if (t <= at(0)) {
    return value(0);
  }
  if (t >= at(end)) {
    return value(end);
  }
  const slope = (i: number) => {
    if (i === 0 || i === end) {
      return 0;
    }
    const a = (value(i) - value(i - 1)) / (at(i) - at(i - 1));
    const b = (value(i + 1) - value(i)) / (at(i + 1) - at(i));
    return a * b > 0 ? (2 * a * b) / (a + b) : (a + b) * 0.18;
  };
  const i = keys.findLastIndex(([from]) => from <= t);
  const h = at(i + 1) - at(i);
  const v = (t - at(i)) / h;
  const u = 1 - v;
  return (
    value(i) * (1 + 2 * v) * u * u +
    slope(i) * h * v * u * u +
    value(i + 1) * v * v * (3 - 2 * v) -
    slope(i + 1) * h * v * v * u
  );
};
const cameraAt = ({ camera, end }: Score, t: number): Camera => {
  const keys = [...camera, [end, ...HOME] as const];
  // The mean of a short window, so what it still jumps at a key is gone too.
  const mean = (of: (key: Key) => number) =>
    [-0.12, -0.06, 0, 0.06, 0.12].reduce(
      (sum, o) => sum + along(keys, t + o, of) / 5,
      0
    );
  // A hand on it: slow waves that fade as the page takes over.
  const w = 1 - rise(end - 1.2, end, t);
  return {
    y: mean((key) => key[1]) + w * (2 * sin(t * 1.37 + 2) + sin(t * 2.7)),
    near: exp(mean((key) => log(key[2]))) * (1 + 0.006 * w * sin(t * 0.9)),
    roll: mean((key) => key[3] ?? 0) + w * 0.004 * sin(t * 0.77),
  };
};

/** What the stage shows round the Soul, for one frame. */
export interface Scene {
  t: number;
  camera: Camera;
  /** The Soul, as it stands now. */
  pose: Coming;
  /** How much of it there is over the page's own stage: 1, and 0 once only that is left. */
  on: number;
}
/** The stage it comes in on. */
export interface Stage {
  /** How wide it is, how high its room, and where across it the Soul stands, in px. */
  size: () => { wide: number; high: number; home: number };
  /** Shows the first of it: all it takes is there. */
  start: () => void;
  /** The light changes to `colour`, `much` of it. */
  air: (colour: Rgb, much: number, quick: boolean) => void;
  /** Shows a frame, `canvas` the Soul as it was drawn for it. */
  show: (scene: Scene, canvas: HTMLCanvasElement) => void;
  /** It is over. */
  end: () => void;
}

/** Follows where it looks to: its eyes at once, its head after them, its body last. */
const attention = () => {
  const pace = 1.15;
  const part = (hz: number, damping: number) => {
    const w = 2 * PI * hz * pace;
    let at = 0;
    let speed = 0;
    return (to: number, h: number) => {
      speed += (w * w * (to - at) - 2 * damping * w * speed) * h;
      at += speed * h;
      return at;
    };
  };
  const axis = () => {
    const [head, body, eyes] = [part(2.4, 0.9), part(1.3, 0.95), part(5, 0.95)];
    let focus = 0;
    return (to: number, h: number) => {
      focus = to + (focus - to) * exp(-h * 44 * pace);
      const turned = head(focus, h);
      return {
        focus,
        head: turned,
        body: body(focus * 0.45, h),
        eyes: eyes(max(-1, min(1, (focus - turned) * 2.2)), h),
      };
    };
  };
  const across = axis();
  const up = axis();
  let x = across(0, 0);
  let y = up(0, 0);
  return {
    step: (toX: number, toY: number, dt: number) => {
      const steps = max(1, ceil(dt * 240));
      for (let i = 0; i < steps; i += 1) {
        x = across(max(-1, min(1, toX)), dt / steps);
        y = up(max(-1, min(1, toY)), dt / steps);
      }
      return { x, y };
    },
  };
};

/**
 * Moments drawn unseen before it starts, so that no first frame of anything is left to make while it
 * plays. Its own first is the last of them: that is what stands there as the stage fades in.
 */
const TRIES = [0.3, 0.9, 1.6, 2.6, 4.5, 0];

export const createArrival = (soul: HeadName, stage: Stage): Entrance => {
  const score = scores[soul];
  const { beat, strength } = tempers[soul].figure;
  const last = max(score.end, score.feels.at(-1)?.[0] ?? 0) + 1.1;
  const looks = attention();
  let tried = 0;
  let t = 0;
  let felt = 0;
  let cued = 0;
  let darting = 0;
  let looking = looks.step(0, 0, 0);
  let camera = cameraAt(score, 0);
  let coming: Coming | undefined;

  const cameraFor = (p: Coming, narrow: boolean) => {
    camera = cameraAt(score, t);
    // The top of its head stays in the picture, whatever its body does, and on a phone clear of the words.
    if (p.ball < 1 && p.y < 120) {
      const top =
        FLOOR + p.y - (FLOOR - score.top) * p.sy * (1 - 0.35 * p.ball);
      const over =
        camera.y - (top + (ROOM / 2 - (narrow ? 46 : 16)) / camera.near);
      if (over > -26) {
        camera.y -=
          (over > 26 ? over : (over + 26) ** 2 / 104) *
          (1 - rise(score.end - 1.2, score.end, t));
      }
    }
    // Who comes from below comes from behind the stage's own edge: nothing is ever cut off on it.
    if (p.under) {
      camera.y -=
        rise(0, 60, p.y) * max(0, camera.y - (490 - ROOM / 2 / camera.near));
    }
  };
  return {
    near: (1.03 * max(...score.camera.map((key) => key[2]))) / STANDS,
    ready: () => score.round !== true || rounds(ball),
    step: (seconds, pose, { arms, feel }) => {
      const warm = tried < TRIES.length;
      const dt = warm ? 0 : seconds;
      t = warm ? (TRIES[tried] ?? 0) : t + dt;
      if (t >= last) {
        stage.end();
        return null;
      }
      const { wide, high, home } = stage.size();
      const unit = high / ROOM;
      const ways: Ways = {
        bounce: score.bounce,
        beat,
        left: home / unit + 170,
        right: (wide - home) / unit + 170,
      };
      const p: Coming = Object.assign(pose, {
        gazeY: 0,
        crest: 0,
        under: false,
        light: 1,
        ring: -1,
        trail: 0,
      });
      for (const [at, act] of score.acts) {
        if (t >= at) {
          act(p, t - at, ways);
        }
      }
      coming = p;
      if (warm) {
        return 0;
      }
      for (const [at, name, much = 1] of score.feels.slice(felt)) {
        if (t >= at) {
          felt += 1;
          stage.air(
            feel(name, much, faces[name]),
            airs[name] * much * strength,
            name === "surprised"
          );
        }
      }
      for (const [at, arm, play] of score.arms.slice(cued)) {
        if (t >= at) {
          cued += 1;
          arms[arm](play);
        }
      }
      looking = looks.step(p.lookX, p.lookY, dt);
      p.lookX = looking.x.head;
      p.lookY = looking.y.head;
      const unsure = score.feels[felt - 1]?.[1] === "unsure" ? 1 : 0;
      darting += (unsure - darting) * (1 - exp(-6 * dt));
      return dt;
    },
    paint: (u, { ball: round, gazeX }: Pose) => {
      const { x, y } = looking;
      const [wide, half] = u.uHead;
      const [yaw, pitch, roll] = u.uTurn;
      const dart =
        darting * tanh(5 * sin(t * 2.3)) * (0.75 + 0.25 * sin(t * 0.9));
      u.uTurn = [yaw, pitch, roll + 0.045 * max(-1, min(1, x.focus * 3))];
      u.uGaze = [
        gazeX * 0.035 + (x.eyes + dart) * 0.108 * wide,
        u.uGaze[1] +
          (coming?.gazeY ?? 0) * 0.03 +
          (y.eyes + 0.3 * dart) * 0.048 * half,
      ];
      u.uSway += (x.body - x.head * 0.45) * 0.035;
      u.uEyeSize = min(1, u.uEyeSize);
      // No hair stands up over the edge while it is behind that.
      const hair = coming?.under === true ? 1 - rise(380, 480, coming.y) : 1;
      u.uFur = (u.uFur + 0.012 * (coming?.crest ?? 0)) * hair;
      u.uSoft = 1 - rise(score.end - 1.2, score.end, t);
      if (round > 0) {
        asBall(u, round, t);
      }
    },
    show: (canvas, p) => {
      if (coming === undefined) {
        return;
      }
      // Only now it stands as it does: what it feels makes it taller too.
      cameraFor(coming, stage.size().wide < 640);
      const { y, near, roll } = camera;
      const wide = canvas.clientWidth;
      const unit = wide / 1.06 / ROOM;
      const middle = FOOT + (MIDDLE - FOOT) * p.ball;
      const small = 1 - 0.24 * p.ball;
      canvas.style.transformOrigin = "0 0";
      canvas.style.transform = [
        `translate(${wide / 2}px,${wide - 1.05 * ROOM * unit + (ROOM / 2) * unit}px)`,
        `scale(${unit * near}) rotate(${roll}rad)`,
        `translate(${p.x}px,${FLOOR + p.y - y}px) rotate(${p.bank}rad)`,
        `scale(${p.sx * small},${p.sy * small})`,
        `translate(${-SQUARE / 2}px,${-SQUARE * middle}px) scale(${SQUARE / wide})`,
      ].join(" ");
      stage.show(
        {
          t,
          camera,
          pose: coming,
          on: 1 - rise(score.end - 1.2, score.end, t),
        },
        canvas
      );
      if (tried < TRIES.length) {
        tried += 1;
        if (tried === TRIES.length) {
          t = 0;
          stage.start();
        }
      }
    },
  };
};
