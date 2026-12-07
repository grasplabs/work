// The guide's mark (guide.tsx): a spotlight on the one control Stephen is
// telling about, on a canvas over the whole window that never catches a
// press. The rest of the window dims and the control stays bright, as
// onboarding walk-throughs do: an outline alone was hard to see (the
// owner's test, 2026-12-05). Round it an even, dotted outline: square dots
// of the system's pixel, evenly spaced along the control's own rounded
// shape a little apart from it, so its corners are as clean as its sides.
// The control itself stays as it is. The dim is the system's shade behind
// a dialog (its scrim token), read from the page as the outline's colour
// is. The outline aimed at now blinks, slowly, so it is seen while the
// eye is on him. Aimed at the next control, the outline there fades in where it is
// while the one before fades out: it never travels across the screen (the
// owner's ask, 2026-11-27). With reduced motion it simply shows. Read from
// the page at each frame (where the control is, in what colour), never
// through React.

/** A dot, and the distance from one dot to the next along the outline, in px. */
const DOT = 3;
const SPACING = 7;
/** One blink of the outline aimed at now, in ms: it pulses, so it is seen from the corner of an eye on him (Ruben). */
const BLINK_MS = 1100;
/** How faint it gets at the low of a blink. */
const BLINK_LOW = 0.3;
/** The clear gap kept round the control, in px. */
const GAP = 5;
/** How quickly an outline fades in or out: a time constant, in ms. */
const FADE_MS = 140;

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

/** The point `at` px along a rounded box's edge, clockwise from its top left corner's end. */
const pointOn = (box: Box, radius: number, at: number): [number, number] => {
  const straightW = box.w - 2 * radius;
  const straightH = box.h - 2 * radius;
  const arc = (Math.PI / 2) * radius;
  const corner = (
    cx: number,
    cy: number,
    from: number,
    along: number
  ): [number, number] => {
    const angle = from + (along / Math.max(arc, 0.001)) * (Math.PI / 2);
    return [cx + radius * Math.cos(angle), cy + radius * Math.sin(angle)];
  };
  let left = at;
  const right = box.x + box.w;
  const bottom = box.y + box.h;
  if (left < straightW) {
    return [box.x + radius + left, box.y];
  }
  left -= straightW;
  if (left < arc) {
    return corner(right - radius, box.y + radius, -Math.PI / 2, left);
  }
  left -= arc;
  if (left < straightH) {
    return [right, box.y + radius + left];
  }
  left -= straightH;
  if (left < arc) {
    return corner(right - radius, bottom - radius, 0, left);
  }
  left -= arc;
  if (left < straightW) {
    return [right - radius - left, bottom];
  }
  left -= straightW;
  if (left < arc) {
    return corner(box.x + radius, bottom - radius, Math.PI / 2, left);
  }
  left -= arc;
  if (left < straightH) {
    return [box.x, bottom - radius - left];
  }
  left -= straightH;
  return corner(box.x + radius, box.y + radius, Math.PI, left);
};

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

  /** When it was last aimed: each blink counts from there, so a new outline starts bright. */
  let aimedAt = performance.now();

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
    context.fillStyle = "#000";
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

  /** Its dots, evenly along the control's shape, `GAP` out from it, `shown` as bright. */
  const paintMark = (mark: Mark, ratio: number, shown: number): void => {
    if (context === null || mark.box === null || mark.alpha < 0.01) {
      return;
    }
    const { box, radius } = around(mark.box, mark.radius);
    const length =
      2 * (box.w - 2 * radius) +
      2 * (box.h - 2 * radius) +
      2 * Math.PI * radius;
    const count = Math.max(4, Math.round(length / SPACING));
    context.globalAlpha = mark.alpha * shown;
    context.fillStyle = paint;
    for (let dot = 0; dot < count; dot += 1) {
      const [x, y] = pointOn(box, radius, (dot * length) / count);
      // On whole device pixels: every dot as crisp as the next.
      const px = Math.round((x - DOT / 2) * ratio) / ratio;
      const py = Math.round((y - DOT / 2) * ratio) / ratio;
      context.fillRect(px, py, DOT, DOT);
    }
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
    // The one aimed at blinks; those fading out only fade.
    const blink = still
      ? 1
      : BLINK_LOW +
        (1 - BLINK_LOW) *
          (0.5 + 0.5 * Math.cos((2 * Math.PI * (now - aimedAt)) / BLINK_MS));
    const key = `${paint}|${shade}|${width}x${height}|${blink.toFixed(2)}|${dimmed.toFixed(3)}|${marks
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
      paintMark(mark, ratio, mark === current ? blink : 1);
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
      aimedAt = performance.now();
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
