// The loading dots of a small head: its outline melts into one round in its
// own colours, the round sinks into a drop, the drop lets go of two more, a
// light runs along the three, and it all comes back just as unhurried.
import type { HeadPose } from "./acts.ts";
import { rise } from "./ease.ts";
import { mix } from "./numbers.ts";
import type { Colours } from "./numbers.ts";

const { PI, cos, max, min } = Math;
/** A drop's half size, half the round the head melts into, and how far apart the drops stand, all in heads. */
const DROP = 0.115;
const ROUND = 0.5;
const GAP = 0.37;

const soft = (a: number, b: number, x: number): number => {
  const v = min(1, max(0, (x - a) / (b - a)));
  return v * v * (3 - 2 * v);
};

/** Whether the head is drawn as its dots now, or on its way to them or back. */
export const melts = ({ ball, drop }: HeadPose): boolean =>
  ball > 0 || drop > 0;

/** What the dots are drawn on, empty, and the head they are drawn from. */
interface Melting {
  context: CanvasRenderingContext2D;
  /** The canvas's side, and the head's own size on it. */
  wide: number;
  unit: number;
  /** Half its width and half its height there. */
  halfWide: number;
  halfHigh: number;
  /** Draws the head itself, its middle at (0, 0). */
  head: (to: CanvasRenderingContext2D) => void;
}

/** The head at (x, y) as it melts into a round of `radius`. */
const drawMelt = (
  to: CanvasRenderingContext2D,
  ink: CanvasGradient,
  { ball, drop, rot, sx, sy }: HeadPose,
  { wide, unit, halfWide, halfHigh, head }: Melting,
  [x, y, radius]: readonly [x: number, y: number, radius: number]
) => {
  const { canvas } = to;
  if (canvas.width !== wide) {
    canvas.width = wide;
    canvas.height = wide;
  }
  const own = 1 - ball;
  const small = 1 + (DROP / ROUND - 1) * drop;
  const round = ROUND * unit;
  to.setTransform(1, 0, 0, 1, 0, 0);
  to.globalCompositeOperation = "copy";
  to.imageSmoothingQuality = "high";
  to.translate(x, y);
  to.scale(
    small * mix(1, round / halfWide, ball),
    small * mix(1, round / halfHigh, ball)
  );
  to.translate(0, halfHigh);
  to.rotate(rot * own);
  to.scale(1 + (sx - 1) * own, 1 + (sy - 1) * own);
  to.translate(0, -halfHigh);
  head(to);
  const wear = soft(0, 0.92, ball);
  if (wear === 0) {
    return;
  }
  // Whatever sticks out of the round is worn away softly, while the round
  // fills in under it and the head's colours run together into one.
  to.setTransform(1, 0, 0, 1, 0, 0);
  const out = radius * (2.3 - 1.3 * wear);
  const edge = max(1, radius * 0.9 * (1 - wear));
  const worn = to.createRadialGradient(x, y, max(0, out - edge), x, y, out);
  worn.addColorStop(0, "#000");
  worn.addColorStop(1, "#0000");
  to.globalCompositeOperation = "destination-in";
  to.fillStyle = worn;
  to.fillRect(0, 0, wide, wide);
  to.fillStyle = ink;
  to.globalCompositeOperation = "destination-over";
  to.globalAlpha = soft(0.3, 0.7, ball);
  to.beginPath();
  to.arc(x, y, radius * (0.62 + 0.38 * soft(0.4, 1, ball)), 0, 2 * PI);
  to.fill();
  to.globalCompositeOperation = "source-atop";
  to.globalAlpha = soft(0.04, 0.88, drop);
  to.fillRect(0, 0, wide, wide);
  to.globalAlpha = 1;
};

/** What draws one head's dots, on a canvas of its own first. */
export const createDots = ([, middle, base, deep]: Colours) => {
  const melt = document.createElement("canvas").getContext("2d");

  return (pose: HeadPose, at: Melting): void => {
    const { context, wide, unit } = at;
    const { ball, drop, part, bob, bobs } = pose;
    const centre = wide / 2;
    const small = DROP * unit;
    const radius = mix(ROUND * unit, small, drop);
    const wave = (n: number) => ((1 - cos((bob - n * 0.17) * 5.4)) / 2) * bobs;
    // One light over all three, from left to right.
    const ink = context.createLinearGradient(
      centre - 0.5 * unit,
      centre - 0.12 * unit,
      centre + 0.5 * unit,
      centre + 0.12 * unit
    );
    ink.addColorStop(0, middle);
    ink.addColorStop(0.42, base);
    ink.addColorStop(0.6, base);
    ink.addColorStop(1, deep);
    context.fillStyle = ink;
    /** The `n`th drop, as bright as the light on it is. */
    const drip = (n: number, x: number, half: number) => {
      context.globalAlpha = 1 - 0.52 * (bobs - wave(n));
      context.beginPath();
      context.arc(x, centre - 0.075 * unit * wave(n), half, 0, 2 * PI);
      context.fill();
      context.globalAlpha = 1;
    };
    // The other two part from it only once it is all one colour.
    const whole = soft(0.04, 0.88, drop) === 1;
    if (whole && part > 0.0005) {
      const side = small * rise(0.12, 0.8, part);
      drip(0, centre - GAP * unit * part, side);
      drip(2, centre + GAP * unit * part, side);
    }
    if (whole) {
      drip(1, centre, radius);
    } else if (melt !== null) {
      const own = 1 - ball;
      drawMelt(melt, ink, pose, at, [
        centre + pose.x * unit * own,
        centre - 0.075 * unit * wave(1) + pose.y * unit * own,
        radius,
      ]);
      context.drawImage(melt.canvas, 0, 0);
    }
  };
};
