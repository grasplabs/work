// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { orbColours } from "./palette.ts";
import { SidebarOrb } from "./sidebar-orb.tsx";

// The Orb's boundary is the browser: its frames, its canvas and whether
// motion is reduced. This browser has no WebGL, so the Orb comes from the
// kit's software painter; the canvas the sidebar shows is the one drawn to.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

/** What the sidebar's canvas shows since it was last cleared. */
interface Shown {
  orbs: number;
  rings: { colour: string; radius: number }[];
}

let shown: Shown = { orbs: 0, rings: [] };
let frames: FrameRequestCallback[] = [];
let clock = 0;
let root: Root | undefined;

const ownContext: unknown = Reflect.get(
  HTMLCanvasElement.prototype,
  "getContext"
);

const nothing = (): void => {
  // Only the Orb and its rings are read.
};

const contextOf = (canvas: HTMLCanvasElement) => {
  let radius = 0;
  return {
    canvas,
    strokeStyle: "",
    arc: (_x: number, _y: number, r: number) => {
      radius = r;
    },
    beginPath: nothing,
    clearRect: () => {
      if (canvas.isConnected) {
        shown = { orbs: 0, rings: [] };
      }
    },
    clip: nothing,
    createImageData: (width: number, height: number) => ({
      data: new Uint8ClampedArray(width * height * 4),
      height,
      width,
    }),
    createRadialGradient: () => ({ addColorStop: nothing }),
    drawImage: () => {
      if (canvas.isConnected) {
        shown.orbs += 1;
      }
    },
    fillRect: nothing,
    moveTo: nothing,
    putImageData: nothing,
    restore: nothing,
    save: nothing,
    scale: nothing,
    stroke() {
      shown.rings.push({ colour: this.strokeStyle, radius });
    },
    translate: nothing,
  };
};

let lastAnswer: ((entries: { isIntersecting: boolean }[]) => void) | undefined;

/** Everything is in view. */
class InView {
  readonly answer: (entries: { isIntersecting: boolean }[]) => void;
  constructor(answer: (entries: { isIntersecting: boolean }[]) => void) {
    this.answer = answer;
    lastAnswer = answer;
  }
  observe() {
    this.answer([{ isIntersecting: true }]);
  }
  readonly disconnect = nothing;
}

/** Runs `seconds` of frames, ten a second, and what each showed. */
const play = (seconds: number): Shown[] =>
  Array.from({ length: Math.round(seconds * 10) }, () => {
    clock += 100;
    const due = frames;
    frames = [];
    for (const frame of due) {
      frame(clock);
    }
    return shown;
  });

const show = (state: "working" | "waiting" | "unread", reduced = false) => {
  vi.stubGlobal("matchMedia", (media: string) => ({
    matches: reduced && media.includes("prefers-reduced-motion"),
    media,
    addEventListener: nothing,
    removeEventListener: nothing,
  }));
  act(() => {
    root?.render(<SidebarOrb state={state} />);
  });
};

describe(SidebarOrb, () => {
  beforeEach(() => {
    shown = { orbs: 0, rings: [] };
    frames = [];
    clock = 0;
    vi.stubGlobal("IntersectionObserver", InView);
    vi.stubGlobal("requestAnimationFrame", (frame: FrameRequestCallback) =>
      frames.push(frame)
    );
    vi.stubGlobal("cancelAnimationFrame", () => {
      frames = [];
    });
    vi.spyOn(performance, "now").mockImplementation(() => clock);
    const contexts = new WeakMap<
      HTMLCanvasElement,
      ReturnType<typeof contextOf>
    >();
    Reflect.set(
      HTMLCanvasElement.prototype,
      "getContext",
      function getContext(this: HTMLCanvasElement, kind: string) {
        if (kind !== "2d") {
          return null;
        }
        const own = contexts.get(this) ?? contextOf(this);
        contexts.set(this, own);
        return own;
      }
    );
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    Reflect.set(HTMLCanvasElement.prototype, "getContext", ownContext);
  });

  it("taps the glass twice while it waits, an amber ring growing from each, then rests before it taps again", () => {
    show("waiting");
    const loop = play(4.2).map(({ rings }) => rings);
    const started = loop.filter(
      (rings, at) => rings.length > (loop[at - 1]?.length ?? 0)
    );
    const [first = []] = started;
    const next = loop[loop.indexOf(first) + 1] ?? [];

    expect(started).toHaveLength(2);
    expect(first[0]?.colour).toBe(orbColours.amber);
    expect(next[0]?.radius).toBeGreaterThan(first[0]?.radius ?? Infinity);
    expect(loop.slice(20).flat()).toStrictEqual([]);
    expect(play(1).some(({ rings }) => rings.length > 0)).toBeTruthy();
  });

  it("stands still with its hand up and one ring when motion is reduced", () => {
    show("waiting", true);

    expect(frames).toHaveLength(0);
    expect(shown.orbs).toBe(1);
    expect(shown.rings).toHaveLength(1);
  });

  it("goes from waiting to work without a ring, and stops drawing once it is the unread dot", () => {
    show("waiting");
    play(0.7);
    show("working");
    const atWork = play(2);
    show("unread");
    play(0.5);

    expect(atWork.every(({ orbs }) => orbs === 1)).toBeTruthy();
    expect(atWork.flatMap(({ rings }) => rings)).toStrictEqual([]);
    expect(shown).toStrictEqual({ orbs: 0, rings: [] });
    expect(frames).toHaveLength(0);
  });

  it("ignores queued IntersectionObserver callbacks delivered after disposal", () => {
    show("waiting");
    const answer = lastAnswer;
    act(() => {
      root?.unmount();
    });
    root = undefined;
    frames = [];
    answer?.([{ isIntersecting: true }]);

    expect(frames).toHaveLength(0);
  });
});
