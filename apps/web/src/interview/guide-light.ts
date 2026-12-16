// The guide's mark (guide.tsx): a spotlight on the one control Stephen is
// telling about, on a canvas over the whole window that never catches a
// press. The rest of the window dims and the control stays bright, as
// onboarding walk-throughs do: an outline alone was hard to see (the
// owner's test, 2026-12-05). A solid outline follows the control's
// rounded corners. Each outline fades in place, keeping the focus on
// the next control even when it is across the screen.

/** The clear gap kept round the control, in px. */
const GAP = 5;
/** How quickly an outline fades in or out: a time constant, in ms. */
const FADE_MS = 45;

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

const boxOf = (element: Element): Box | null => {
  const rect = element.getBoundingClientRect();
  return rect.width === 0 && rect.height === 0
    ? null
    : { x: rect.left, y: rect.top, w: rect.width, h: rect.height };
};

const approach = (from: number, to: number, step: number): number =>
  from + (to - from) * step;

/** A control's corner radius as it is drawn, in px. */
const radiusOf = (element: Element): number => {
  const given = getComputedStyle(element).borderTopLeftRadius;
  const amount = Number(/^[\d.]+/u.exec(given)?.[0] ?? 0);
  // A share of its width (his round orb, 50%): the outline goes round it as a circle.
  return given.endsWith("%")
    ? (amount / 100) * element.getBoundingClientRect().width
    : amount;
};

/** An outline: round which control, how its corner is drawn, how much it shows. */
interface Mark {
  target: Element;
  radius: number;
  box: Box | null;
  alpha: number;
}

/** The control's box, `GAP` out from it, and its corner there. */
const around = (markBox: Box, markRadius: number) => {
  const box = {
    x: markBox.x - GAP,
    y: markBox.y - GAP,
    w: markBox.w + 2 * GAP,
    h: markBox.h + 2 * GAP,
  };
  return { box, radius: Math.min(markRadius + GAP, box.w / 2, box.h / 2) };
};

export interface Light {
  /** Where the outline goes: a control, or nowhere (it fades). */
  aim: (target: Element | null) => void;
  stop: () => void;
}

/**
 * Lights, on `canvas` (fixed over the window), the control it is aimed
 * at, in the colours `colours` reads (the outline's `mark`, and the
 * `shade` the rest is dimmed with), until stopped; `still` under reduced
 * motion.
 */
export const startLight = (
  canvas: HTMLCanvasElement,
  colours: () => { mark: string; shade: string },
  still: boolean
): Light => {
  const context = canvas.getContext("2d");
  /** The outline aimed at now, and those fading out. */
  let current: Mark | null = null;
  let leaving: Mark[] = [];
  /** How far the window is dimmed, 0 to 1: while a control is lit, and fading after. */
  let dimmed = 0;
  let last = performance.now();
  let frame = 0;
  let paint = "";
  let shade = "";
  /** The canvas's own size, in CSS px: a phone's toolbar coming and going changes the window's, not its. */
  let width = 0;
  let height = 0;
  let paintAt = -Infinity;
  let drawn = "";

  const fit = (): number => {
    const ratio = window.devicePixelRatio || 1;
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    const pixelsWide = Math.round(width * ratio);
    const pixelsHigh = Math.round(height * ratio);
    if (canvas.width !== pixelsWide || canvas.height !== pixelsHigh) {
      canvas.width = pixelsWide;
      canvas.height = pixelsHigh;
      drawn = "";
    }
    return ratio;
  };

  /** The window dimmed, with the controls lit kept bright, each as far as it shows. */
  const paintDim = (marks: readonly Mark[]): void => {
    if (context === null || dimmed < 0.01) {
      return;
    }
    context.globalAlpha = dimmed;
    context.fillStyle = shade;
    context.fillRect(0, 0, width, height);
    context.globalCompositeOperation = "destination-out";
    // Erased with an opaque fill: `destination-out` takes away as much as the fill's own alpha,
    // so the translucent shade would leave the lit control under a film of it.
    context.fillStyle = "black";
    for (const mark of marks) {
      if (mark.box === null || mark.alpha < 0.01) {
        continue;
      }
      const { box, radius } = around(mark.box, mark.radius);
      context.globalAlpha = mark.alpha;
      context.beginPath();
      context.roundRect(box.x, box.y, box.w, box.h, radius);
      context.fill();
    }
    context.globalCompositeOperation = "source-over";
    context.globalAlpha = 1;
  };

  const paintMark = (mark: Mark): void => {
    if (context === null || mark.box === null || mark.alpha < 0.01) {
      return;
    }
    const { box, radius } = around(mark.box, mark.radius);
    context.globalAlpha = mark.alpha;
    context.strokeStyle = paint;
    context.lineWidth = 2;
    context.beginPath();
    context.roundRect(box.x, box.y, box.w, box.h, radius);
    context.stroke();
    context.globalAlpha = 1;
  };

  const draw = (now: number): void => {
    frame = requestAnimationFrame(draw);
    if (context === null) {
      return;
    }
    const ratio = fit();
    const dt = Math.min(80, now - last);
    last = now;
    const step = still ? 1 : 1 - Math.exp(-dt / FADE_MS);
    // Each stays round its control as it is now: a layout that moves takes it along.
    for (const mark of [...leaving, ...(current === null ? [] : [current])]) {
      mark.box = boxOf(mark.target) ?? mark.box;
    }
    if (current !== null) {
      current.alpha = approach(current.alpha, 1, step);
      // Settled at full, not a hair under it for ever.
      current.alpha = current.alpha > 0.995 ? 1 : current.alpha;
    }
    for (const mark of leaving) {
      mark.alpha = approach(mark.alpha, 0, step);
    }
    leaving = leaving.filter((mark) => mark.alpha >= 0.01);
    dimmed = approach(dimmed, current === null ? 0 : 1, step);
    if (current === null) {
      dimmed = dimmed < 0.005 ? 0 : dimmed;
    } else {
      dimmed = dimmed > 0.995 ? 1 : dimmed;
    }
    if (now - paintAt > 400) {
      ({ mark: paint, shade } = colours());
      paintAt = now;
    }
    const marks = [...leaving, ...(current === null ? [] : [current])];
    const key = `${paint}|${shade}|${width}x${height}|${dimmed.toFixed(3)}|${marks
      .map(({ box, alpha }) =>
        box === null
          ? "-"
          : `${box.x.toFixed(1)},${box.y.toFixed(1)},${box.w.toFixed(1)},${box.h.toFixed(1)},${alpha.toFixed(3)}`
      )
      .join(";")}`;
    // Nothing moved: nothing to draw again.
    if (key === drawn) {
      return;
    }
    drawn = key;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);
    paintDim(marks);
    for (const mark of marks) {
      paintMark(mark);
    }
  };

  frame = requestAnimationFrame(draw);
  return {
    aim: (next) => {
      if (next === current?.target) {
        return;
      }
      if (current !== null) {
        leaving = [...leaving, current];
      }
      current =
        next === null
          ? null
          : {
              target: next,
              radius: radiusOf(next),
              box: boxOf(next),
              alpha: 0,
            };
    },
    stop: () => {
      cancelAnimationFrame(frame);
    },
  };
};
