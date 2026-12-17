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

/** A media query the stage asked about, and who listens for its change. */
interface Query {
  media: string;
  matches: boolean;
  heard: Set<(event: { matches: boolean }) => void>;
  addEventListener: (
    kind: string,
    hear: (event: { matches: boolean }) => void
  ) => void;
  removeEventListener: (
    kind: string,
    hear: (event: { matches: boolean }) => void
  ) => void;
}

/** Every media query the stage asked about. */
const queries: Query[] = [];
/** Whether the person asked for reduced motion. */
let reduce = false;

/** The browser's `matchMedia`, answering reduced motion as `reduce` says. */
const matchMediaOf = (media: string): Query => {
  const heard = new Set<(event: { matches: boolean }) => void>();
  const query: Query = {
    media,
    matches: media.includes("reduce") ? reduce : true,
    heard,
    addEventListener: (_kind, hear) => {
      heard.add(hear);
    },
    removeEventListener: (_kind, hear) => {
      heard.delete(hear);
    },
  };
  queries.push(query);
  return query;
};

/** How many listen for a change of any media query. */
const listening = () =>
  queries.reduce((count, query) => count + query.heard.size, 0);

/** The screen's pixel density changes, as when a window moves to another screen. */
const densityChanges = () => {
  for (const query of queries.filter(({ media }) =>
    media.startsWith("(resolution")
  )) {
    for (const hear of query.heard) {
      hear({ matches: false });
    }
  }
};

/**
 * Every canvas asked for a context the tests didn't give it: the stage's
 * shared layer, asked for WebGL, which this browser has none of.
 */
const layers: HTMLCanvasElement[] = [];
const browsersContext = Object.getOwnPropertyDescriptor(
  HTMLCanvasElement.prototype,
  "getContext"
);

/** The stage's shared layer, the last it made. */
const layerNow = () => {
  const layer = layers.at(-1);
  if (layer === undefined) {
    throw new Error("The stage made no layer.");
  }
  return layer;
};

/** A canvas on the page, its box `size` px square (0: none, as when hidden), `top` px down the window. */
const canvasOf = (size = 40, top = 0) => {
  const canvas = document.createElement("canvas");
  const context = contextOf(canvas);
  const box = { size };
  Object.defineProperty(canvas, "getContext", {
    value: (kind: string) => (kind === "2d" ? context : null),
  });
  Object.defineProperty(canvas, "clientWidth", { get: () => box.size });
  Object.defineProperty(canvas, "clientHeight", { get: () => box.size });
  Object.defineProperty(canvas, "getBoundingClientRect", {
    value: () => new DOMRect(0, top, box.size, box.size),
  });
  document.body.append(canvas);
  return { canvas, box };
};

/** A still Orb in `canvas`. */
const mountIn = (canvas: HTMLCanvasElement) => {
  const orb = mountOrb(canvas, {
    colour: "#2F6B4F",
    framing: "solo",
    state: "idle",
  });
  if (orb === undefined) {
    throw new Error("The stage refused a canvas with a 2D context.");
  }
  mounted.push(orb);
  return orb;
};

/** A still Orb on the page, its box `size` px square. */
const still = (size = 40) => {
  const { canvas, box } = canvasOf(size);
  return { canvas, box, orb: mountIn(canvas) };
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

/** Runs `count` frames 16 ms apart, as a live Orb keeps asking for them. */
const framesFor = (count: number) => {
  for (let ran = 0; ran < count; ran += 1) {
    const due = frames.splice(0);
    clock += 16;
    for (const run of due) {
      run(clock);
    }
  }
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
    vi.stubGlobal("matchMedia", matchMediaOf);
    Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
      configurable: true,
      value(this: HTMLCanvasElement) {
        layers.push(this);
        return null;
      },
    });
  });

  afterEach(() => {
    for (const orb of mounted.splice(0)) {
      orb.stop();
    }
    painted.clear();
    watchers.length = 0;
    queries.length = 0;
    reduce = false;
    frames = [];
    layers.length = 0;
    if (browsersContext !== undefined) {
      Object.defineProperty(
        HTMLCanvasElement.prototype,
        "getContext",
        browsersContext
      );
    }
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

  it("looks ahead from a box with no size, and its handle does nothing once it is stopped", () => {
    const hidden = still(0);
    inView();
    untilStill();
    const atRest = pictureOf(hidden.canvas);
    hidden.orb.lookAt({ x: 10, y: 10 });
    const fromNoSize = {
      asked: frames.length,
      ahead: pictureOf(hidden.canvas),
    };
    // Given a size, it looks where it is told.
    hidden.box.size = 40;
    inView();
    untilStill();
    const sizedRest = pictureOf(hidden.canvas);
    hidden.orb.lookAt({ x: 0, y: 20 });
    untilStill();
    const sized = pictureOf(hidden.canvas) !== sizedRest;

    const count = countOf(hidden.canvas);
    hidden.orb.stop();
    hidden.orb.state("think");
    hidden.orb.colour("#C1727C");
    hidden.orb.agents(2);
    hidden.orb.live(true);
    hidden.orb.lookAt(null);
    hidden.orb.turn();
    hidden.orb.nod();
    hidden.orb.stop();
    expect({
      fromNoSize,
      sized,
      stopped: {
        asked: frames.length,
        painted: countOf(hidden.canvas) - count,
      },
    }).toStrictEqual({
      fromNoSize: { asked: 0, ahead: atRest },
      sized: true,
      stopped: { asked: 0, painted: 0 },
    });
  });

  it("keeps the Orb mounted in a canvas since when the one before it is stopped again", () => {
    const bystander = still();
    const { canvas } = canvasOf();
    const before = mountIn(canvas);
    before.stop();
    const after = mountIn(canvas);
    before.stop();
    inView();
    untilStill();
    const first = countOf(canvas);
    after.state("think");
    untilStill();
    expect({
      watched: watchers.map(({ watched }) => watched.has(canvas)),
      painted: [first, countOf(canvas) > first],
      bystander: countOf(bystander.canvas),
    }).toStrictEqual({
      watched: [true, true],
      // Each Orb mounted in it drew itself once, as it was mounted.
      painted: [2, true],
      bystander: 1,
    });
  });

  it("draws an Orb as it is mounted where its box has a size on the screen, as its first frame would, and none elsewhere", () => {
    const { canvas: drawn } = canvasOf();
    const { canvas: unsized } = canvasOf(0);
    // Further down a long page, out of the window.
    const { canvas: below } = canvasOf(40, window.innerHeight + 400);
    mountIn(drawn);
    mountIn(unsized);
    mountIn(below);
    const atMount = {
      drawn: countOf(drawn),
      unsized: countOf(unsized),
      below: countOf(below),
      asked: frames.length,
    };
    const picture = pictureOf(drawn);
    inView();
    untilStill();
    // The same still drawn by the frame loop alone, in a canvas mounted out of view.
    const { canvas: later, box } = canvasOf(0);
    mountIn(later);
    box.size = 40;
    inView();
    untilStill();

    const { canvas: alive } = canvasOf();
    const live = mountOrb(alive, {
      colour: "#2F6B4F",
      framing: "solo",
      state: "idle",
      live: true,
    });
    if (live !== undefined) {
      mounted.push(live);
    }
    const liveAtMount = countOf(alive);
    inView();
    framesFor(3);

    expect({
      atMount,
      afterFrames: countOf(drawn),
      belowOnceSeen: countOf(below),
      belowSizedOnceSeen: below.width === drawn.width && below.width !== 300,
      sameAsTheLoops: picture === pictureOf(later),
      liveAtMount,
      liveFrames: countOf(alive) - liveAtMount,
    }).toStrictEqual({
      // Drawn before any frame, and no frame asked for it.
      atMount: {
        drawn: 1,
        unsized: 0,
        below: 0,
        asked: 0,
      },
      // The loop leaves the still it already has.
      afterFrames: 1,
      // Off the window: drawn by the loop once it is seen, as ever.
      belowOnceSeen: 1,
      belowSizedOnceSeen: true,
      sameAsTheLoops: true,
      // A live one drawn as it is mounted, then every frame as before.
      liveAtMount: 1,
      liveFrames: 3,
    });
  });

  it("repaints a live canvas at each visible size before intersection reports catch up", () => {
    const { canvas, box } = canvasOf(0);
    const orb = mountIn(canvas);
    orb.live(true);
    const resize = watchers.at(-1);
    for (const size of [52, 108, 184, 128]) {
      box.size = size;
      const before = countOf(canvas);
      resize?.answer([{ target: canvas, isIntersecting: false }]);
      expect(canvas.width).toBe(size);
      expect(countOf(canvas)).toBe(before + 1);
    }
    const before = countOf(canvas);
    inView();
    framesFor(2);
    expect(countOf(canvas)).toBe(before + 2);
  });

  it("draws a live Orb as it is mounted already in its state, not easing into it after", () => {
    const { canvas: idle } = canvasOf();
    const { canvas: listens } = canvasOf();
    for (const [canvas, state] of [
      [idle, "idle"],
      [listens, "listen"],
    ] as const) {
      const orb = mountOrb(canvas, {
        colour: "#2F6B4F",
        framing: "solo",
        state,
        live: true,
      });
      if (orb !== undefined) {
        mounted.push(orb);
      }
    }
    expect({
      drawn: [countOf(idle), countOf(listens)],
      listening: pictureOf(listens) !== pictureOf(idle),
    }).toStrictEqual({ drawn: [1, 1], listening: true });
  });

  it("draws a live Orb under reduced motion once as it is mounted, the still the loop would draw", () => {
    reduce = true;
    const { canvas: alive } = canvasOf();
    const live = mountOrb(alive, {
      colour: "#2F6B4F",
      framing: "solo",
      state: "idle",
      live: true,
    });
    if (live !== undefined) {
      mounted.push(live);
    }
    const atMount = countOf(alive);
    // The same Orb drawn by the loop alone: mounted with no size, then seen.
    const { canvas: later, box } = canvasOf(0);
    const loops = mountOrb(later, {
      colour: "#2F6B4F",
      framing: "solo",
      state: "idle",
      live: true,
    });
    if (loops !== undefined) {
      mounted.push(loops);
    }
    box.size = 40;
    inView();
    untilStill();
    expect({
      atMount,
      afterSeen: countOf(alive),
      same: pictureOf(alive) === pictureOf(later),
    }).toStrictEqual({ atMount: 1, afterSeen: 1, same: true });
  });

  it("draws an Orb in view anew as its box changes size, before the page is shown with it blank", () => {
    const { canvas, box, orb } = still();
    const other = still();
    inView();
    untilStill();
    const before = countOf(canvas);
    const others = countOf(other.canvas);
    box.size = 60;
    inView();
    // No frame has run: the observers answer before the page is painted.
    expect(countOf(canvas)).toBe(before + 1);
    expect(countOf(other.canvas)).toBe(others);
    // The same for one that is alive, and the loop goes on with it.
    orb.live(true);
    framesFor(2);
    const alive = countOf(canvas);
    box.size = 40;
    inView();
    expect(countOf(canvas)).toBe(alive + 1);
  });

  it("gives back all it holds with its last Orb, and makes it again for the next", () => {
    const first = still();
    inView();
    untilStill();
    const layer = layerNow();
    first.orb.stop();
    const given = {
      watched: watchers.reduce((count, { watched }) => count + watched.size, 0),
      listening: listening(),
      frames: frames.length,
    };
    // A context lost after the stage let it go answers nothing.
    layer.dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
    const afterLoss = frames.length;
    const next = still();
    inView();
    untilStill();
    expect({
      given,
      afterLoss,
      remade: {
        layer: layerNow() !== layer,
        observers: watchers.length,
        listening: listening(),
        painted: countOf(next.canvas),
      },
    }).toStrictEqual({
      given: { watched: 0, listening: 0, frames: 0 },
      afterLoss: 0,
      remade: { layer: true, observers: 4, listening: 2, painted: 1 },
    });
  });

  it("paints every Orb again when the screen's pixel density changes, and watches for the next", () => {
    const orbs = [still(), still()];
    inView();
    untilStill();
    densityChanges();
    untilStill();
    densityChanges();
    untilStill();
    expect({
      painted: orbs.map(({ canvas }) => countOf(canvas)),
      listening: listening(),
    }).toStrictEqual({ painted: [3, 3], listening: 2 });
  });

  it("paints every Orb again, still, when its context is lost and when it is restored", () => {
    const orbs = [still(), still()];
    inView();
    untilStill();
    const layer = layerNow();
    const lost = new Event("webglcontextlost", { cancelable: true });
    layer.dispatchEvent(lost);
    const ranLost = untilStill();
    layer.dispatchEvent(new Event("webglcontextrestored"));
    const ranRestored = untilStill();
    expect({
      kept: lost.defaultPrevented,
      ran: [ranLost, ranRestored],
      painted: orbs.map(({ canvas }) => countOf(canvas)),
    }).toStrictEqual({ kept: true, ran: [1, 1], painted: [3, 3] });
  });

  it("paints each change once, as a still, with reduced motion, sub-agents and all", () => {
    reduce = true;
    const { canvas, orb } = still();
    inView();
    const ran: number[] = [untilStill()];
    const pictures = [pictureOf(canvas)];
    for (const count of [2, 3, 0]) {
      orb.agents(count);
      ran.push(untilStill());
      pictures.push(pictureOf(canvas));
    }
    orb.state("think");
    ran.push(untilStill());
    expect({
      ran,
      painted: countOf(canvas),
      // Two out, three out, and back in as it started.
      pictures: new Set(pictures).size,
      backIn: pictures.at(-1) === pictures[0],
    }).toStrictEqual({
      ran: [1, 1, 1, 1, 1],
      painted: 5,
      pictures: 3,
      backIn: true,
    });
  });

  it("moves a still for its turn and its sub-agents, not only paints where they end", () => {
    const { orb } = still();
    inView();
    untilStill();
    const ran: number[] = [];
    orb.turn();
    ran.push(untilStill());
    orb.agents(2);
    ran.push(untilStill());
    expect(ran.map((count) => count > 2)).toStrictEqual([true, true]);
  });

  it("stands as a still within one answer of stopping being alive", () => {
    const { canvas, orb } = still();
    inView();
    untilStill();
    orb.live(true);
    framesFor(30);
    const alive = countOf(canvas);
    orb.live(false);
    const ran = untilStill();
    expect({
      alive,
      withinAnAnswer: ran <= Math.ceil(0.3 / 0.016) + 2,
      painted: countOf(canvas) - alive,
    }).toStrictEqual({ alive: 31, withinAnAnswer: true, painted: ran });
  });
});
