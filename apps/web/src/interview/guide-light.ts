// The scrim follows the controls as they move or resize. Only the cutouts
// cross-fade between steps, so the light never travels across the screen.
const fadeMs = 200;

interface Corner {
  x: number;
  y: number;
}

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
  radii: Corner[];
}

const lengthOf = (value: string, side: number): number => {
  const amount = Number(value.replace(/(?:px|%)$/u, "")) || 0;
  return value.endsWith("%") ? (amount / 100) * side : amount;
};

const boxOf = (element: Element): Box | null => {
  const { left, top, width, height } = element.getBoundingClientRect();
  if (width === 0 || height === 0) {
    return null;
  }
  const style = getComputedStyle(element);
  // CSS resolves horizontal and vertical percentages against different sides.
  // roundRect scales overlapping corners together, including full-radius pills.
  const radii = [
    style.borderTopLeftRadius,
    style.borderTopRightRadius,
    style.borderBottomRightRadius,
    style.borderBottomLeftRadius,
  ].map((corner) => {
    const [horizontal = "0", vertical = horizontal] = corner.split(" ");
    return { x: lengthOf(horizontal, width), y: lengthOf(vertical, height) };
  });
  return { x: left, y: top, w: width, h: height, radii };
};

interface Mark {
  target: Element;
  box: Box | null;
  alpha: number;
}

export interface Light {
  /** Where the light goes: a control, or nowhere (it fades). */
  aim: (target: Element | null) => void;
  stop: () => void;
}

export const startLight = (
  canvas: HTMLCanvasElement,
  scrim: () => string,
  still: boolean
): Light => {
  const context = canvas.getContext("2d");
  /** The control lit now, and those fading out. */
  let current: Mark | null = null;
  let leaving: Mark[] = [];
  /** How far the window is dimmed, 0 to 1: while a control is lit, and fading after. */
  let dimmed = 0;
  let last = performance.now();
  let frame = 0;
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
    context.fillStyle = "#000";
    for (const mark of marks) {
      if (mark.box === null || mark.alpha < 0.01) {
        continue;
      }
      const { box } = mark;
      context.globalAlpha = mark.alpha;
      context.beginPath();
      context.roundRect(box.x, box.y, box.w, box.h, box.radii);
      context.fill();
    }
    context.globalCompositeOperation = "source-over";
    context.globalAlpha = 1;
  };

  const draw = (now: number): void => {
    frame = requestAnimationFrame(draw);
    if (context === null) {
      return;
    }
    const ratio = fit();
    const step = still ? 1 : Math.max(0, now - last) / fadeMs;
    last = now;
    if (current !== null) {
      current.alpha = Math.min(1, current.alpha + step);
    }
    for (const mark of leaving) {
      mark.alpha -= step;
    }
    leaving = leaving.filter((mark) => mark.alpha > 0);
    dimmed =
      current === null
        ? Math.max(0, dimmed - step)
        : Math.min(1, dimmed + step);
    if (now - paintAt > 400) {
      shade = scrim();
      paintAt = now;
    }
    const marks = [...leaving, ...(current === null ? [] : [current])];
    for (const mark of marks) {
      mark.box = boxOf(mark.target) ?? mark.box;
    }
    const key = JSON.stringify([
      shade,
      width,
      height,
      dimmed,
      marks.map(({ box, alpha }) => [box, alpha]),
    ]);
    // Nothing moved: nothing to draw again.
    if (key === drawn) {
      return;
    }
    drawn = key;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);
    paintDim(marks);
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
      current = next === null ? null : { target: next, box: null, alpha: 0 };
    },
    stop: () => {
      cancelAnimationFrame(frame);
    },
  };
};
