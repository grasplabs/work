import { orbMotion, orbParts, rgbOf } from "./engine.ts";
import type { OrbState, Rgb } from "./engine.ts";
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
// when it comes into view and again only when what it shows changed; one
// that stops being alive runs on a moment to settle, then stands. With
// reduced motion every Orb is a still of its pose. One observer tells the
// stage which Orbs are in view, and one which changed size.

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
  /** Speech driven by this level, 0 to 1, asked every frame; undefined for the kit's own. */
  levelFrom: (levelOf: (() => number) | undefined) => void;
  turn: () => void;
  nod: () => void;
  stop: () => void;
}

/** How long an Orb that stops being alive runs on to settle, in seconds. */
const SETTLE = 1.2;

interface Instance {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  motion: ReturnType<typeof orbMotion>;
  pigment: Rgb;
  framing: OrbFraming;
  live: boolean;
  /** Seconds it runs on after it stopped being alive. */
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

/** The page's one WebGL layer, made with the first Orb; its painter undefined until first asked, null where there is none. */
let layer: HTMLCanvasElement | undefined;
let gpu: GpuPaint | null | undefined;

const reducedQuery = () =>
  window.matchMedia("(prefers-reduced-motion: reduce)");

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

/** Sizes an Orb's canvas to its box, as the kit's `size()` does, in its framing. */
const measure = (each: Instance) => {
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
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  each.w = w;
  each.h = h;
  each.scale = radius * dpr;
  each.x = width * 0.5 * dpr;
  // The kit sets the Orb a little under its frame's middle, its shadow under it.
  const middle =
    framing === "room" ? height * 0.5 + 0.1346 * radius : height * 0.51;
  each.y = middle * dpr;
};

const paint = (each: Instance, dt: number, calm: boolean) => {
  if (each.levelOf !== undefined) {
    each.motion.level(each.levelOf());
  }
  const { rig, frame, t } = each.motion.step(dt, calm);
  const parts = orbParts(rig, frame, t, each.pigment);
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
  shared(parts, each.scale, each.x, each.y, each.w, each.h);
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
  const calm = reducedQuery().matches;
  let again = false;
  for (const each of instances) {
    if (!calm && moving(each)) {
      paint(each, dt, false);
      each.dirty = false;
      each.settling = each.live ? 0 : each.settling - dt;
      again ||= moving(each);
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
    if (each.motion.follow) {
      const box = each.canvas.getBoundingClientRect();
      each.motion.look(
        (event.clientX - box.left - box.width * 0.5) / (box.width * 0.465),
        (box.top + box.height * 0.536 - event.clientY) / (box.height * 0.62)
      );
    }
  }
};

let observers: { view: IntersectionObserver; size: ResizeObserver } | undefined;

/** The stage's layer, observers and listeners, made with its first Orb. */
const watch = () => {
  if (observers !== undefined) {
    return observers;
  }
  layer = document.createElement("canvas");
  layer.addEventListener("webglcontextlost", (event) => {
    event.preventDefault();
    gpu = null;
    redrawAll();
  });
  layer.addEventListener("webglcontextrestored", () => {
    gpu = undefined;
    redrawAll();
  });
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
      if (each !== undefined) {
        measure(each);
        each.dirty = true;
      }
    }
    wake();
  });
  document.addEventListener("visibilitychange", wake);
  reducedQuery().addEventListener("change", redrawAll);
  window.addEventListener("pointermove", onPointer, { passive: true });
  observers = { view, size };
  return observers;
};

/**
 * Puts an Orb on the stage in `canvas`, in `colour` (`#RRGGBB`), idle and
 * still; none where the canvas has no 2D context.
 */
export const mountOrb = (
  canvas: HTMLCanvasElement,
  { colour, framing }: { colour: string; framing: OrbFraming }
): OrbHandle | undefined => {
  const ctx = canvas.getContext("2d");
  if (
    ctx === null ||
    typeof IntersectionObserver === "undefined" ||
    typeof ResizeObserver === "undefined"
  ) {
    return undefined;
  }
  const each: Instance = {
    canvas,
    ctx,
    motion: orbMotion(),
    pigment: rgbOf(colour),
    framing,
    live: false,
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
  let shown: OrbState = "idle";
  const { view, size } = watch();
  instances.add(each);
  byCanvas.set(canvas, each);
  measure(each);
  view.observe(canvas);
  size.observe(canvas);
  const changed = () => {
    each.dirty = true;
    wake();
  };
  return {
    colour: (hex) => {
      each.pigment = rgbOf(hex);
      changed();
    },
    state: (next) => {
      if (next !== shown) {
        shown = next;
        each.motion.setState(next);
        changed();
      }
    },
    agents: (count) => {
      if (count > 0) {
        each.motion.count(count);
      }
      each.motion.split(count > 0);
      changed();
    },
    live: (on) => {
      if (each.live && !on) {
        each.settling = SETTLE;
      }
      each.live = on;
      changed();
    },
    follow: (on) => {
      each.motion.follow = on;
    },
    levelFrom: (levelOf) => {
      each.levelOf = levelOf;
    },
    turn: () => {
      each.motion.turn();
      changed();
    },
    nod: () => {
      each.motion.nod();
      changed();
    },
    stop: () => {
      instances.delete(each);
      byCanvas.delete(canvas);
      view.unobserve(canvas);
      size.unobserve(canvas);
    },
  };
};
