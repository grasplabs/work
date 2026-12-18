import { durations } from "@grasp-os/ui/lib/tokens.values";

import { orbMotion, orbParts, rgbOf } from "./engine.ts";
import type { OrbPerformance, OrbState, Parts, Rgb } from "./engine.ts";
import { orbPainter } from "./paint-2d.ts";
import { orbGpu } from "./paint-gl.ts";
import type { GpuPaint } from "./paint-gl.ts";

// Every Orb on the page, drawn by one stage. A browser allows a page only
// a few live WebGL contexts (often 16), and the Agents page can show
// dozens of cards, so no Orb has a context of its own: each draws into its
// own small 2D canvas, and the stage holds the page's one WebGL 2 context
// on a canvas of its own, off the page. To paint an Orb it runs the kit's
// shader once at that Orb's size in that canvas's corner and copies the
// result into the Orb's canvas, in the same task. That canvas only grows,
// to the largest Orb painted, so a frame never reallocates it. Where WebGL
// 2 is missing or lost, each Orb paints itself with the kit's software
// painter, as the kit does.
//
// One frame loop steps every Orb that is alive (`live`) and in view while
// the tab is shown. An Orb that is not alive is a still: painted once
// when it comes into view and again only when what it shows changed. What
// changes a still (its state, its colour, a turn, a nod, its gaze, its
// sub-agents, or its stopping being alive) moves it for one answer,
// Damsko's `duration.open` (300 ms), read from its token, and then it is
// painted as a still again: no Orb that is not alive keeps the loop
// running longer than that. With reduced motion every Orb is a still of
// its pose. One observer tells the stage which Orbs are in view, and one
// which changed size; a change of the screen's pixel density repaints
// them all. With its last Orb the stage gives back everything it holds:
// its layer, the GPU's program and context, its observers and listeners.

/** How an Orb sits in its box: `solo` fills it; `room` is the kit's own frame, with room for sub-agents either side. */
export type OrbFraming = "solo" | "room";

/** An Orb on the stage, as its component drives it. */
export interface OrbHandle {
  colour: (hex: string) => void;
  state: (next: OrbState) => void;
  /** Sub-agents out, 1 to 3; 0 brings them back in. */
  agents: (count: number) => void;
  live: (on: boolean) => void;
  follow: (on: boolean) => void;
  /**
   * Looks at `point` (viewport client px) until told otherwise; null looks ahead
   * again. A still turns its eyes within one answer and stands again, gaze kept.
   * The point becomes a direction once, from where the Orb is as it is called:
   * a scroll or a move of the Orb afterwards doesn't turn its eyes again.
   */
  lookAt: (point: { x: number; y: number } | null) => void;
  /** Speech driven by this level, 0 to 1, asked every frame; undefined for the kit's own. */
  levelFrom: (levelOf: (() => number) | undefined) => void;
  redraw: () => void;
  turn: () => void;
  nod: () => void;
  stop: () => void;
}

/** Damsko's `duration.open`, in seconds: how long every answer to a person runs. */
const answer = durations.open / 1000;

interface Instance {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  motion: ReturnType<typeof orbMotion>;
  pigment: Rgb;
  /** The colour it is going to, and how much of that way it still has, 1 to 0. */
  toward: Rgb;
  fading: number;
  framing: OrbFraming;
  live: boolean;
  shadow: boolean;
  /** A moving performer can pass the pointer after the event that called it. */
  pointer?: { x: number; y: number; left: number };
  /** Seconds it moves on for, answering a change, before it stands as a still again. */
  settling: number;
  visible: boolean;
  /** What it shows changed since it was painted. */
  dirty: boolean;
  levelOf: (() => number) | undefined;
  paintSoft: ReturnType<typeof orbPainter> | undefined;
  /** Its geometry in device pixels: its canvas, the Orb's radius, its middle. */
  w: number;
  h: number;
  scale: number;
  x: number;
  y: number;
}

const instances = new Set<Instance>();
const byCanvas = new WeakMap<Element, Instance>();
/** Standalone canvas painters sharing the stage's one WebGL context. */
let stamps = 0;

/** The page's one WebGL layer, made with the first Orb; its painter undefined until first asked, null where there is none. */
let layer: HTMLCanvasElement | undefined;
let gpu: GpuPaint | null | undefined;
/** Whether motion is to be reduced, as the stage last read it. */
let calmNow = false;

/** The shared GPU painter, made the first time it is asked for; undefined where there is none. */
const gpuNow = () => {
  if (gpu === undefined && layer !== undefined) {
    try {
      gpu = orbGpu(layer) ?? null;
    } catch {
      gpu = null;
    }
  }
  return gpu ?? undefined;
};

/**
 * Sizes an Orb's canvas to its box, as the kit's `size()` does, in its
 * framing; whether its picture changes with it (a canvas sized again is
 * blank).
 */
const measure = (each: Instance): boolean => {
  const { canvas, framing } = each;
  const width = canvas.clientWidth || 1;
  const height = canvas.clientHeight || 1;
  const radius =
    framing === "room"
      ? Math.min(width * 0.222, height * 0.318, 640)
      : Math.min(width, height) * 0.345;
  const accelerated = gpuNow() !== undefined;
  const dpr = Math.min(
    Math.max(1, window.devicePixelRatio),
    accelerated ? 2.5 : 1.75,
    (accelerated ? 1600 : 700) / height
  );
  const w = Math.max(1, Math.round(width * dpr));
  const h = Math.max(1, Math.round(height * dpr));
  const sized = canvas.width !== w || canvas.height !== h;
  if (sized) {
    canvas.width = w;
    canvas.height = h;
  }
  // The kit sets the Orb a little under its frame's middle, its shadow under it.
  const middle =
    framing === "room" ? height * 0.5 + 0.1346 * radius : height * 0.51;
  const placed = {
    scale: radius * dpr,
    x: width * 0.5 * dpr,
    y: middle * dpr,
  };
  const moved =
    placed.scale !== each.scale || placed.x !== each.x || placed.y !== each.y;
  each.w = w;
  each.h = h;
  each.scale = placed.scale;
  each.x = placed.x;
  each.y = placed.y;
  return sized || moved;
};

/** Its colour this frame: a new one is reached over one answer, at once in a still of its pose. */
const tint = (each: Instance, dt: number, calm: boolean) => {
  if (each.fading === 0) {
    return;
  }
  const left = calm ? 0 : Math.max(0, each.fading - dt / answer);
  const share = 1 - left / each.fading;
  each.pigment = [
    each.pigment[0] + (each.toward[0] - each.pigment[0]) * share,
    each.pigment[1] + (each.toward[1] - each.pigment[1]) * share,
    each.pigment[2] + (each.toward[2] - each.pigment[2]) * share,
  ];
  each.fading = left;
};

/**
 * A point in viewport client px, as the kit's gaze reads it: -1 to 1 from
 * the Orb's eyes each way; null for an Orb with no size on the page (hidden
 * or gone), which has nowhere to look from.
 */
const facing = (
  each: Instance,
  clientX: number,
  clientY: number
): { x: number; y: number } | null => {
  const box = each.canvas.getBoundingClientRect();
  if (!(box.width > 0 && box.height > 0)) {
    return null;
  }
  return {
    x: (clientX - box.left - box.width * 0.5) / (box.width * 0.465),
    y: (box.top + box.height * 0.536 - clientY) / (box.height * 0.62),
  };
};

const paint = (each: Instance, dt: number, calm: boolean) => {
  tint(each, dt, calm);
  if (each.levelOf !== undefined) {
    each.motion.level(each.levelOf());
  }
  const { pointer, motion } = each;
  if (pointer !== undefined && pointer.left > 0 && motion.follow && !calm) {
    pointer.left -= dt;
    const toward = facing(each, pointer.x, pointer.y);
    if (toward !== null) {
      motion.look(toward.x, toward.y);
    }
  }
  const { rig, frame, t } = motion.step(dt, calm);
  const parts = orbParts(rig, frame, t, each.pigment, each.shadow);
  const shared = gpuNow();
  if (shared === undefined || layer === undefined) {
    each.paintSoft ??= orbPainter(each.ctx);
    each.paintSoft(parts, each.scale, each.x, each.y);
    return;
  }
  if (layer.width < each.w || layer.height < each.h) {
    layer.width = Math.max(layer.width, each.w);
    layer.height = Math.max(layer.height, each.h);
  }
  shared.paint(parts, each.scale, each.x, each.y, each.w, each.h);
  each.ctx.clearRect(0, 0, each.w, each.h);
  each.ctx.drawImage(
    layer,
    0,
    layer.height - each.h,
    each.w,
    each.h,
    0,
    0,
    each.w,
    each.h
  );
};

let frameId = 0;
let previous = 0;

/** Whether an Orb moves this frame: alive or settling, and in view. */
const moving = (each: Instance) =>
  each.visible && (each.live || each.settling > 0);

/** One frame of every Orb that moves, and a still of each that changed. */
const step = (ms: number) => {
  frameId = 0;
  if (document.hidden) {
    previous = 0;
    return;
  }
  const dt = previous
    ? Math.min(Math.max((ms - previous) * 0.001, 0.001), 0.079)
    : 0.016;
  previous = ms;
  const calm = calmNow;
  let again = false;
  for (const each of instances) {
    if (!calm && moving(each)) {
      paint(each, dt, false);
      each.dirty = false;
      each.settling = each.live ? 0 : each.settling - dt;
      // Its answer over: painted as a still once more, this frame.
      each.dirty = !moving(each);
      again ||= moving(each) || each.dirty;
    } else if (each.dirty && each.visible) {
      // A still of its pose: the kit's reduced-motion picture of it.
      paint(each, 0.016, true);
      each.dirty = false;
    }
  }
  if (again) {
    frameId = requestAnimationFrame(step);
  } else {
    previous = 0;
  }
};

/** Runs the frame loop, if it isn't running. */
const wake = () => {
  if (frameId === 0 && !document.hidden) {
    frameId = requestAnimationFrame(step);
  }
};

/** Everything measured and painted again: the renderer or the motion preference changed. */
const redrawAll = () => {
  for (const each of instances) {
    measure(each);
    each.dirty = true;
  }
  wake();
};

/** Where the pointer is, for every Orb that follows it: its gaze turns toward it, wherever it is on the page. */
const onPointer = (event: PointerEvent) => {
  if (event.pointerType === "touch") {
    return;
  }
  for (const each of instances) {
    if (each.pointer !== undefined && each.motion.follow) {
      each.pointer = { x: event.clientX, y: event.clientY, left: answer };
      continue;
    }
    const toward = each.motion.follow
      ? facing(each, event.clientX, event.clientY)
      : null;
    if (toward !== null) {
      each.motion.look(toward.x, toward.y);
    }
  }
};

/** What the stage holds while it has Orbs, all given back with its last. */
interface Held {
  view: IntersectionObserver;
  size: ResizeObserver;
  /** Removes every listener it added. */
  unlisten: () => void;
}

let held: Held | undefined;

const onLost = (event: Event) => {
  event.preventDefault();
  gpu = null;
  redrawAll();
};

const onRestored = () => {
  gpu = undefined;
  redrawAll();
};

/** Makes the shared WebGL layer once, for both live Orbs and standalone stamps. */
const ensureLayer = (): HTMLCanvasElement => {
  if (layer === undefined) {
    layer = document.createElement("canvas");
    layer.addEventListener("webglcontextlost", onLost);
    layer.addEventListener("webglcontextrestored", onRestored);
  }
  return layer;
};

/** Releases the shared WebGL layer once neither Orbs nor stamps remain. */
const releaseLayer = () => {
  if (instances.size > 0 || stamps > 0) {
    return;
  }
  // Its listeners first: losing the context on purpose answers nothing.
  layer?.removeEventListener("webglcontextlost", onLost);
  layer?.removeEventListener("webglcontextrestored", onRestored);
  gpu?.dispose();
  gpu = undefined;
  if (layer !== undefined) {
    layer.width = 0;
    layer.height = 0;
  }
  layer = undefined;
};

const onReduced = (event: MediaQueryListEvent) => {
  calmNow = event.matches;
  redrawAll();
};

let stopDensity = () => {
  // Nothing watched yet.
};

/** The screen's pixel density, watched for its next change, which repaints every Orb sharp. */
const watchDensity = () => {
  const query = window.matchMedia(
    `(resolution: ${String(window.devicePixelRatio)}dppx)`
  );
  const onChange = () => {
    query.removeEventListener("change", onChange);
    redrawAll();
    stopDensity = watchDensity();
  };
  query.addEventListener("change", onChange);
  return () => {
    query.removeEventListener("change", onChange);
  };
};

/** Whether `canvas` has a size and some of it is within the window (its layout read now). */
const onScreen = (canvas: HTMLCanvasElement): boolean => {
  if (canvas.clientWidth === 0 || canvas.clientHeight === 0) {
    return false;
  }
  const box = canvas.getBoundingClientRect();
  return (
    box.bottom > 0 &&
    box.right > 0 &&
    box.top < window.innerHeight &&
    box.left < window.innerWidth
  );
};

/** The stage's layer, observers and listeners, made with its first Orb. */
const watch = (): Held => {
  if (held !== undefined) {
    return held;
  }
  ensureLayer();
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  calmNow = reduced.matches;
  const view = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      const each = byCanvas.get(entry.target);
      if (each !== undefined) {
        each.visible = entry.isIntersecting;
      }
    }
    wake();
  });
  const size = new ResizeObserver((entries) => {
    for (const entry of entries) {
      const each = byCanvas.get(entry.target);
      // Its first answer, as it is watched, is the size it was drawn at.
      if (each !== undefined && measure(each)) {
        each.dirty = true;
        // Its canvas is blank now, and the page is shown before the loop's next frame: one in
        // view is drawn here, as it stands, or it would blink out as it changes size.
        // Resize can run before the first intersection report, or just as a hidden Orb
        // returns. Check the new box before leaving a cleared canvas for another frame.
        if (each.visible || onScreen(each.canvas)) {
          const still = calmNow || !(each.live || each.settling > 0);
          paint(each, still ? 0.016 : 0, still);
          each.dirty = !still;
        }
      }
    }
    wake();
  });
  document.addEventListener("visibilitychange", wake);
  reduced.addEventListener("change", onReduced);
  window.addEventListener("pointermove", onPointer, { passive: true });
  stopDensity = watchDensity();
  held = {
    view,
    size,
    unlisten: () => {
      document.removeEventListener("visibilitychange", wake);
      reduced.removeEventListener("change", onReduced);
      window.removeEventListener("pointermove", onPointer);
      stopDensity();
    },
  };
  return held;
};

/** Gives back all the stage holds, once its last Orb is gone; the next Orb makes it again. */
const release = () => {
  if (held === undefined) {
    return;
  }
  held.view.disconnect();
  held.size.disconnect();
  held.unlisten();
  held = undefined;
  if (frameId !== 0) {
    cancelAnimationFrame(frameId);
    frameId = 0;
  }
  previous = 0;
  releaseLayer();
};

/** A standalone Orb stamp that paints into a caller's 2D canvas via the stage's shared WebGL layer. */
export interface OrbStamp {
  /** Paints `parts` at radius `scale` inside an `n×n` square and copies it into `into` at `(dx, dy, dw, dh)`. */
  paint: (
    parts: Parts,
    scale: number,
    n: number,
    into: CanvasRenderingContext2D,
    dx: number,
    dy: number,
    dw: number,
    dh: number
  ) => void;
  /** Releases this stamp; frees the shared GPU layer when nothing else holds it. */
  dispose: () => void;
}

/**
 * Acquires a stamp backed by the stage's single WebGL 2 context (with 2D
 * software fallback), for scenes that composite the Orb with other canvas art.
 */
export const createOrbStamp = (): OrbStamp => {
  stamps += 1;
  ensureLayer();
  let disposed = false;
  let soft: HTMLCanvasElement | undefined;
  let softCtx: CanvasRenderingContext2D | null = null;
  let paintSoft: ReturnType<typeof orbPainter> | undefined;
  return {
    paint: (parts, scale, n, into, dx, dy, dw, dh) => {
      if (disposed) {
        return;
      }
      const mid = n / 2;
      const shared = gpuNow();
      if (shared !== undefined && layer !== undefined) {
        if (layer.width < n || layer.height < n) {
          layer.width = Math.max(layer.width, n);
          layer.height = Math.max(layer.height, n);
        }
        shared.paint(parts, scale, mid, mid, n, n);
        into.drawImage(layer, 0, layer.height - n, n, n, dx, dy, dw, dh);
        return;
      }
      if (soft === undefined) {
        soft = document.createElement("canvas");
        soft.width = Math.max(328, n);
        soft.height = Math.max(328, n);
        softCtx = soft.getContext("2d");
        if (softCtx !== null) {
          paintSoft = orbPainter(softCtx);
        }
      }
      if (softCtx === null || paintSoft === undefined) {
        return;
      }
      if (soft.width < n || soft.height < n) {
        soft.width = Math.max(soft.width, n);
        soft.height = Math.max(soft.height, n);
      }
      softCtx.clearRect(0, 0, n, n);
      paintSoft(parts, scale, mid, mid);
      into.drawImage(soft, 0, 0, n, n, dx, dy, dw, dh);
    },
    dispose: () => {
      if (disposed) {
        return;
      }
      disposed = true;
      stamps -= 1;
      if (soft !== undefined) {
        soft.width = 0;
        soft.height = 0;
        soft = undefined;
      }
      softCtx = null;
      paintSoft = undefined;
      releaseLayer();
    },
  };
};

/**
 * Puts an Orb on the stage in `canvas`, in `colour` (`#RRGGBB`), still,
 * already in `state` (alive from the start with `live`), and draws it there
 * at once where the canvas has a size and is on the screen; none where the
 * canvas has no 2D context.
 */
export const mountOrb = (
  canvas: HTMLCanvasElement,
  {
    colour,
    framing,
    state,
    live = false,
    shadow = true,
    perform,
  }: {
    colour: string;
    framing: OrbFraming;
    state: OrbState;
    /** Alive from the start: its frames run as soon as it is in view. */
    live?: boolean;
    shadow?: boolean;
    perform?: OrbPerformance | undefined;
  }
): OrbHandle | undefined => {
  const ctx = canvas.getContext("2d");
  if (
    ctx === null ||
    typeof IntersectionObserver === "undefined" ||
    typeof ResizeObserver === "undefined"
  ) {
    return undefined;
  }
  const { view, size } = watch();
  const each: Instance = {
    canvas,
    ctx,
    motion: orbMotion(answer, { perform }),
    ...(perform === undefined ? {} : { pointer: { x: 0, y: 0, left: 0 } }),
    pigment: rgbOf(colour),
    toward: rgbOf(colour),
    fading: 0,
    framing,
    shadow,
    live,
    settling: 0,
    visible: false,
    dirty: true,
    levelOf: undefined,
    paintSoft: undefined,
    w: 1,
    h: 1,
    scale: 1,
    x: 0,
    y: 0,
  };
  // What it shows, so only a change answers.
  let shown = state;
  each.motion.setState(state);
  let pigment = colour;
  let out = 0;
  let looked = "";
  instances.add(each);
  byCanvas.set(canvas, each);
  // Drawn at once where it already has a size and is on the screen: a view
  // transition captures the new page before the frame loop's first frame
  // (styles.css `agent-new`: a new agent's Orb gliding to its chat), and
  // would take a blank canvas. A still, or any Orb under reduced motion, as
  // the loop would paint it first, which the loop then leaves; a live one in
  // its pose now, with no time passed, so its frames after it are those it
  // would have had. An Orb off the screen, or with no size, is neither
  // measured nor drawn here: the size observer's first answer measures it
  // and the loop draws it once it is seen, as ever.
  if (onScreen(canvas)) {
    measure(each);
    if (live && !calmNow) {
      // It arrives already in its state, as a still does: its pose is
      // taken at once (a step as reduced motion takes it, with no time),
      // so landing on a page plays no easing into it after the glide.
      each.motion.step(0, true);
      paint(each, 0, false);
    } else {
      paint(each, 0.016, true);
      each.dirty = false;
    }
  }
  view.observe(canvas);
  size.observe(canvas);
  /** Whether it is still on the stage: once stopped, its handle does nothing. */
  const gone = () => !instances.has(each);
  /** What it shows changed: a still moves for one answer, then stands again. */
  const changed = () => {
    each.dirty = true;
    if (!each.live) {
      each.settling = answer;
    }
    wake();
  };
  return {
    colour: (hex) => {
      if (gone()) {
        return;
      }
      if (hex !== pigment) {
        pigment = hex;
        each.toward = rgbOf(hex);
        each.fading = 1;
        changed();
      }
    },
    state: (next) => {
      if (gone()) {
        return;
      }
      if (next !== shown) {
        shown = next;
        each.motion.setState(next);
        changed();
      }
    },
    agents: (count) => {
      if (gone()) {
        return;
      }
      if (count !== out) {
        out = count;
        if (count > 0) {
          each.motion.count(count);
        }
        each.motion.split(count > 0);
        changed();
      }
    },
    live: (on) => {
      if (gone()) {
        return;
      }
      if (on !== each.live) {
        each.live = on;
        changed();
      }
    },
    follow: (on) => {
      if (gone()) {
        return;
      }
      each.motion.follow = on;
    },
    lookAt: (point) => {
      if (gone()) {
        return;
      }
      // A point it can't look toward from where it is: ahead.
      const toward = point === null ? null : facing(each, point.x, point.y);
      const key = toward === null ? "" : `${toward.x} ${toward.y}`;
      if (key !== looked) {
        looked = key;
        each.motion.gaze(toward);
        changed();
      }
    },
    levelFrom: (levelOf) => {
      if (gone()) {
        return;
      }
      each.levelOf = levelOf;
    },
    redraw: changed,
    turn: () => {
      if (gone()) {
        return;
      }
      each.motion.turn();
      changed();
    },
    nod: () => {
      if (gone()) {
        return;
      }
      each.motion.nod();
      changed();
    },
    stop: () => {
      // Once only: a second stop never touches the Orb mounted in the
      // same canvas since.
      if (!instances.delete(each)) {
        return;
      }
      if (byCanvas.get(canvas) === each) {
        byCanvas.delete(canvas);
        view.unobserve(canvas);
        size.unobserve(canvas);
      }
      if (instances.size === 0) {
        release();
      }
    },
  };
};
