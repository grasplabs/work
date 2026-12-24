// Stephen hugs everyone in the line: how each figure there takes part, and what is round them.
import { fling } from "../arrival/arms.ts";
import type { Gesture } from "../drawing/arm.ts";
import { clasp, held, wave } from "../drawing/arm.ts";
import { smooth } from "../drawing/ease.ts";
import { faces, surprised } from "../drawing/faces.ts";
import type { FeelingName } from "../drawing/feeling.ts";
import type { Entrance } from "../drawing/figure.ts";
import { mix } from "../drawing/numbers.ts";
import { createArms, outAt, seenAt, wideAt } from "./arms.ts";
import type { Out } from "./arms.ts";
import { createMoves } from "./moves.ts";
import type { Cue, Hugger, Move, Reach } from "./moves.ts";

export { FOOT } from "../drawing/figure.ts";
export { armsReady } from "./arms.ts";
export type { Move } from "./moves.ts";

const { exp, max, min } = Math;

const gestures: Record<Cue["gesture"], Gesture> = {
  cheer: held(300, 760, 480, [-1, -12, -46, 34, -8, 0.95, 0.02, 0.9, 1.05]),
  clasp,
  fling,
  wave,
};

/** How each feeling shows: whoever is startled has it stand on end, and its eyes wide. */
const shown: typeof faces = {
  ...faces,
  surprised: {
    ...surprised,
    eyeWide: 1.08,
    eyeTall: 1.24,
    eyeSize: 1.5,
    crest: 1,
  },
};

/** One in the line, and how wide the square is it is drawn in. */
export interface Stands extends Hugger {
  square: number;
}
/** Where they stand, in px from its top left corner. */
export interface HugStage {
  line: readonly Stands[];
  stephen: Stands;
  /** Both over all of it, his arms on them: behind the others, and before them. */
  layers: readonly [HTMLCanvasElement, HTMLCanvasElement];
  /** How far they go on over its top, and how many pixels one px of it is there. */
  top: number;
  sharp: number;
  /** Shows a frame: how each stands, in the line's order, and how far all that is round them has gone. */
  show: (moves: readonly Move[], gone: number) => void;
  /** It is over. */
  end: () => void;
}

interface Frame {
  moves: readonly Move[];
  arms: readonly [Reach, Reach];
  out: Out;
  gone: number;
  seen: boolean;
}

/** How long everyone takes to go back once he lets go, in seconds; what is under way still goes on for a moment. */
const BACK = 0.4;
const ON = 0.056;
const NUMBERS = [
  "x",
  "y",
  "bank",
  "sx",
  "sy",
  "lean",
  "roll",
  "lookX",
  "lookY",
  "gazeX",
  "gazeY",
  "open",
  "much",
] as const;
const between = (from: Move, to: Move, share: number): Move => {
  const move = { ...from };
  for (const key of NUMBERS) {
    move[key] = mix(from[key], to[key], share);
  }
  return move;
};

export const createHug = ({
  line,
  stephen,
  layers,
  top,
  sharp,
  show,
  end,
}: HugStage) => {
  const moves = createMoves(line, stephen);
  const arms = createArms(layers, {
    x: stephen.x,
    y: stephen.y,
    square: stephen.square,
    wide: stephen.w,
    top,
    sharp,
  });
  /** As he holds them, at `t`. */
  const frameAt = (t: number): Frame => ({
    moves: moves.at(t).moves,
    arms: moves.at(wideAt(t)).arms,
    out: outAt(t),
    gone:
      min(1, max(0, (t - 0.9) / 0.35)) * (1 - min(1, max(0, (t - 5.2) / 0.5))),
    seen: seenAt(t),
  });
  /** The same `since` he let go at `t`. */
  const letGo = (t: number, since: number): Frame => {
    const share = smooth(0, BACK, since);
    const { arms: reaches, out, gone, seen } = frameAt(t);
    const last = moves.at(t + ON * (1 - exp(-since / ON))).moves;
    const home = moves.at(0).moves;
    const left = 1 - share;
    const down = (arm: Reach): Reach => ({
      ...arm,
      front: mix(arm.front, 1, share),
    });
    return {
      moves: last.map((move, i) => between(move, home[i] ?? move, share)),
      arms: [down(reaches[0]), down(reaches[1])],
      out: {
        swing: out.swing * left,
        stretch: out.stretch * left,
        hand: out.hand * left,
        apart: out.apart * left,
      },
      gone: gone * left,
      seen,
    };
  };

  // One time for all of them, which the first of them that is stepped in a frame takes on.
  let t = 0;
  let loose: number | undefined;
  let frame: Frame | null = frameAt(0);
  const stop = () => {
    if (frame !== null) {
      frame = null;
      arms.clear();
      end();
    }
  };
  const goOn = (to: number) => {
    if (frame === null || to <= t) {
      return;
    }
    t = to;
    if (loose === undefined ? t >= moves.seconds : t >= loose + BACK) {
      stop();
      return;
    }
    frame = loose === undefined ? frameAt(t) : letGo(loose, t - loose);
    show(frame.moves, frame.gone);
  };

  const entranceOf = (one: Stands, i: number): Entrance => {
    let own = 0;
    let gazeY = 0;
    let feeling: FeelingName = "calm";
    let cued: Cue | undefined;
    return {
      near: 1,
      ready: () => true,
      step: (seconds, pose, { arms: [left, right], feel }) => {
        own += seconds;
        goOn(own);
        const move = frame?.moves[i];
        if (move === undefined) {
          if (feeling !== "calm") {
            feel("calm", 1, faces.calm);
          }
          return null;
        }
        const px = 512 / one.square;
        pose.x += move.x * px;
        pose.y += move.y * px;
        pose.bank += move.bank;
        pose.sx *= move.sx;
        pose.sy *= move.sy;
        pose.lean += move.lean;
        pose.roll += move.roll;
        pose.lookX += move.lookX;
        pose.lookY += move.lookY;
        pose.gazeX += move.gazeX;
        pose.openL *= move.open;
        pose.openR *= move.open;
        ({ gazeY } = move);
        const { cue } = move;
        if (cue?.gesture !== cued?.gesture || cue?.hands !== cued?.hands) {
          cued = cue;
          if (cue !== undefined && cue.hands !== "right") {
            left(gestures[cue.gesture]);
          }
          if (cue !== undefined && cue.hands !== "left") {
            right(gestures[cue.gesture]);
          }
        }
        const felt = move.much > 0.12 ? move.feeling : "calm";
        if (felt !== feeling) {
          feeling = felt;
          feel(
            felt,
            felt === "calm" ? 1 : 0.55 + 0.45 * move.much,
            shown[felt]
          );
        }
        return seconds;
      },
      paint: (u) => {
        u.uGaze = [u.uGaze[0], u.uGaze[1] + gazeY * 0.03];
        // Its fur lies down: raised past its edge it is a white line round it.
        u.uFur -= min(1, own / 0.3) * max(0, u.uFur - 0.011);
      },
      ...(one === stephen && {
        arms: (lying, pose) => {
          if (frame?.seen !== true) {
            arms.clear();
            return 0;
          }
          arms.draw(lying, pose, frame.arms, frame.out);
          return frame.out.apart;
        },
      }),
    };
  };
  return {
    /** What each figure takes part with, in the line's order. */
    entrances: line.map(entranceOf),
    /** Everyone goes back, now. */
    release: (): void => {
      loose ??= t;
    },
    /** It is over at once, wherever they are. */
    stop,
  };
};
