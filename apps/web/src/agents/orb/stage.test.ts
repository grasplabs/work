// @vitest-environment happy-dom
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { mountOrb } from "./stage.ts";
import type { OrbHandle } from "./stage.ts";

// The stage's boundary is the browser: frames, observers and canvases.
// This browser has no WebGL, so every Orb paints with the kit's software
// painter, whose every picture ends in one `putImageData` on its canvas.

/** What each canvas was last painted with, and how often. */
const painted = new Map<HTMLCanvasElement, { count: number; last: string }>();
let frames: FrameRequestCallback[] = [];
/** An entry of an observer's, as the stage reads one. */
interface Seen {
  isIntersecting: boolean;
  target: Element;
}
const mounted: OrbHandle[] = [];
let clock = 1000;

/** What the fake context does where the painter only sets something up. */
const nothing = (): void => {
  // Only the picture is counted.
};

/** A 2D context with what the software painter calls, counting its pictures. */
const contextOf = (canvas: HTMLCanvasElement) => {
  const record = { count: 0, last: "" };
  painted.set(canvas, record);
  const gradient = { addColorStop: nothing };
  return {
    canvas,
    createImageData: (width: number, height: number) => ({
      data: new Uint8ClampedArray(width * height * 4),
      height,
      width,
    }),
    createRadialGradient: () => gradient,
    fillRect: nothing,
    putImageData: (image: { data: Uint8ClampedArray }) => {
      record.count += 1;
      record.last = image.data.join(",");
    },
    restore: nothing,
    save: nothing,
    scale: nothing,
    translate: nothing,
  };
};

/** Every observer the stage made. */
const watchers: Watcher[] = [];

/** An observer, as the stage makes one of either kind: it notes what it watches. */
class Watcher {
  readonly watched = new Set<Element>();
  readonly answer: (entries: Seen[]) => void;
  constructor(answer: (entries: Seen[]) => void) {
    this.answer = answer;
    watchers.push(this);
  }
  observe(element: Element) {
    this.watched.add(element);
  }
  unobserve(element: Element) {
    this.watched.delete(element);
  }
  disconnect() {
    this.watched.clear();
  }
}

/** A still Orb, 40 by 40 px, on the page. */
const still = () => {
  const canvas = document.createElement("canvas");
  const context = contextOf(canvas);
  Object.defineProperty(canvas, "getContext", {
    value: (kind: string) => (kind === "2d" ? context : null),
  });
  Object.defineProperty(canvas, "clientWidth", { value: 40 });
  Object.defineProperty(canvas, "clientHeight", { value: 40 });
  Object.defineProperty(canvas, "getBoundingClientRect", {
    value: () => new DOMRect(0, 0, 40, 40),
  });
  document.body.append(canvas);
  const orb = mountOrb(canvas, {
    colour: "#2F6B4F",
    framing: "solo",
    state: "idle",
  });
  if (orb === undefined) {
    throw new Error("The stage refused a canvas with a 2D context.");
  }
  mounted.push(orb);
  return { canvas, orb };
};

/** Every Orb mounted so far comes into view, at the size it has. */
const inView = () => {
  for (const { answer, watched } of watchers) {
    answer([...watched].map((target) => ({ isIntersecting: true, target })));
  }
};

/** Runs frames 16 ms apart until the loop stops; how many ran. */
const untilStill = () => {
  let ran = 0;
  while (frames.length > 0) {
    const due = frames.splice(0);
    clock += 16;
    for (const run of due) {
      run(clock);
    }
    ran += 1;
    if (ran > 1000) {
      throw new Error("The stage never stopped painting.");
    }
  }
  return ran;
};

const countOf = (canvas: HTMLCanvasElement) => painted.get(canvas)?.count ?? 0;
const pictureOf = (canvas: HTMLCanvasElement) =>
  painted.get(canvas)?.last ?? "";

describe("the Orbs' stage", () => {
  beforeEach(() => {
    vi.stubGlobal("requestAnimationFrame", (next: FrameRequestCallback) => {
      frames.push(next);
      return frames.length;
    });
    vi.stubGlobal("cancelAnimationFrame", () => {
      frames = [];
    });
    vi.stubGlobal("IntersectionObserver", Watcher);
    vi.stubGlobal("ResizeObserver", Watcher);
  });

  afterEach(() => {
    for (const orb of mounted.splice(0)) {
      orb.stop();
    }
    painted.clear();
    watchers.length = 0;
    frames = [];
    vi.unstubAllGlobals();
  });

  it("turns the eyes of only the stills told to look, within one answer, then stops painting", () => {
    const first = still();
    const second = still();
    const bystander = still();
    inView();
    untilStill();
    const atRest = pictureOf(first.canvas);
    const before = [first, second, bystander].map(({ canvas }) =>
      countOf(canvas)
    );

    first.orb.lookAt({ x: 0, y: 20 });
    second.orb.lookAt({ x: 40, y: 20 });
    const ran = untilStill();
    const looking = {
      // Painted in every frame of the shift, after the one still each had.
      first: countOf(first.canvas) - 1,
      second: countOf(second.canvas) - 1,
      bystander: countOf(bystander.canvas) - 1,
      // The still keeps the gaze: each looks its own way, and not ahead.
      firstAhead: pictureOf(first.canvas) === atRest,
      secondAhead: pictureOf(second.canvas) === atRest,
      same: pictureOf(first.canvas) === pictureOf(second.canvas),
    };

    first.orb.lookAt(null);
    untilStill();

    expect({
      before,
      // 300 ms of 16 ms frames, and one still after.
      withinAnAnswer: ran <= Math.ceil(0.3 / 0.016) + 2,
      looking,
      backAhead: pictureOf(first.canvas) === atRest,
      bystanderAfter: countOf(bystander.canvas),
    }).toStrictEqual({
      before: [1, 1, 1],
      withinAnAnswer: true,
      looking: {
        first: ran,
        second: ran,
        bystander: 0,
        firstAhead: false,
        secondAhead: false,
        same: false,
      },
      backAhead: true,
      bystanderAfter: 1,
    });
  });
});
