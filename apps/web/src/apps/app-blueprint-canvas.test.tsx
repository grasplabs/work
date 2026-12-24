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

import { AppBlueprintCanvas } from "./app-blueprint-canvas.tsx";
import { sketchMs, sketchStrokes } from "./app-sketch.ts";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

// Reduced motion as the reader sets it, switchable while the canvas is shown.
const motion = { reduced: false, listeners: new Set<() => void>() };
const ownMedia = window.matchMedia.bind(window);

const setReduced = (reduced: boolean) => {
  motion.reduced = reduced;
  for (const listener of motion.listeners) {
    listener();
  }
};

// The canvas coming into view, when the test says so.
const enter = vi.fn<() => void>();

const show = async () => {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root?.render(
      <AppBlueprintCanvas hint="Describe your app in chat.">
        <button type="button">Open chat</button>
      </AppBlueprintCanvas>
    );
    await Promise.resolve();
  });
  const ink = () =>
    [...host.querySelectorAll("[data-slot=app-sketch] path")].map(
      (path) => path.getAttribute("d") ?? ""
    );
  return { host, ink };
};

/** How many strokes have ink, and whether every one is finished. */
const state = (ink: string[]) => ({
  drawn: ink.filter((d) => d !== "").length,
  finished: ink.every((d) => d.startsWith("M")),
});

/** Animation frames for `ms` of the play, run by the fake clock. */
const play = (ms: number) => {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
};

const pendingFrames = () => vi.getTimerCount();

/**
 * Animation frames every `interval` ms, each with its own time, run by the
 * fake clock: what a screen at another refresh rate gives the play.
 */
const framesEvery = (interval: number) => {
  vi.useRealTimers();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.stubGlobal("requestAnimationFrame", (draw: FrameRequestCallback) =>
    setTimeout(() => {
      draw(Date.now());
    }, interval)
  );
  vi.stubGlobal("cancelAnimationFrame", (handle: number) => {
    clearTimeout(handle);
  });
};

/** The sheet's left edge at each moment since `from`, as the page lays it out. */
const slide = (
  host: HTMLElement,
  leftAt: (elapsed: number) => number,
  from: number
) => {
  const sheet = host.querySelector("[data-slot=app-sketch] svg") ?? host;
  // A new box on every read, where the sheet is by then.
  const box = () =>
    DOMRect.fromRect({
      x: leftAt(Date.now() - from),
      y: 0,
      width: 500,
      height: 300,
    });
  vi.spyOn(sheet, "getBoundingClientRect").mockImplementation(box);
};

/** How many strokes have ink, and whether Stephen is there. */
const shown = (host: HTMLElement, ink: () => string[]) => ({
  drawn: state(ink()).drawn,
  stephen: host.querySelector("[data-slot=soul-figure]") !== null,
});

/** Seen, and the sheet held still long enough for the play to start. */
const enterAndSettle = () => {
  act(() => {
    enter();
  });
  play(400);
};

describe("the New app canvas", () => {
  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ["requestAnimationFrame", "cancelAnimationFrame"],
    });
    vi.spyOn(window, "matchMedia").mockImplementation((query) => {
      const media = ownMedia(query);
      if (query.includes("prefers-reduced-motion")) {
        Object.defineProperties(media, {
          matches: { get: () => motion.reduced },
          addEventListener: {
            value: (_type: string, listener: () => void) => {
              motion.listeners.add(listener);
            },
          },
          removeEventListener: {
            value: (_type: string, listener: () => void) => {
              motion.listeners.delete(listener);
            },
          },
        });
      }
      return media;
    });
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        notify: ((entries: { isIntersecting: boolean }[]) => void) | undefined;
        constructor(notify: (entries: { isIntersecting: boolean }[]) => void) {
          this.notify = notify;
        }
        observe() {
          enter.mockImplementation(() => {
            this.notify?.([{ isIntersecting: true }]);
          });
        }
        disconnect() {
          this.notify = undefined;
        }
      }
    );
  });

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
    sessionStorage.clear();
    motion.reduced = false;
    motion.listeners.clear();
    enter.mockReset();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("shows its sketch and Stephen as decoration, beside the words and controls it frames", async () => {
    setReduced(true);
    const { host } = await show();
    const sketch = host.querySelector("[data-slot=app-sketch]");
    expect({
      hidden: sketch?.getAttribute("aria-hidden"),
      stephen: sketch?.querySelector("[data-slot=soul-figure]") !== null,
      hint: host.textContent.includes("Describe your app in chat."),
      control: host.querySelector("button")?.textContent,
    }).toStrictEqual({
      hidden: "true",
      stephen: true,
      hint: true,
      control: "Open chat",
    });
  });

  it("shows the finished sketch at once under reduced motion", async () => {
    setReduced(true);
    const { ink } = await show();
    expect({ ...state(ink()), frames: pendingFrames() }).toStrictEqual({
      drawn: sketchStrokes.length,
      finished: true,
      frames: 0,
    });
  });

  it("draws the sketch stroke by stroke once it is seen, stops when done, and shows it finished on a return visit", async () => {
    const first = await show();
    const unseen = { ...state(first.ink()), frames: pendingFrames() };
    enterAndSettle();
    play(sketchMs / 2);
    const midway = state(first.ink());
    play(sketchMs);
    const done = { ...state(first.ink()), frames: pendingFrames() };
    act(() => {
      root?.unmount();
    });
    const again = await show();
    expect({
      unseen,
      midwayPartly: midway.drawn > 0 && !midway.finished,
      done,
      again: { ...state(again.ink()), frames: pendingFrames() },
    }).toStrictEqual({
      unseen: { drawn: 0, finished: false, frames: 0 },
      midwayPartly: true,
      done: { drawn: sketchStrokes.length, finished: true, frames: 0 },
      again: { drawn: sketchStrokes.length, finished: true, frames: 0 },
    });
  });

  it.each([8, 16])(
    "waits for the sheet to hold still 200 ms before Stephen arrives, as the chat opening beside it moves the canvas (%i ms frames)",
    async (interval) => {
      framesEvery(interval);
      const { host, ink } = await show();
      // The canvas slides left for its first 400 ms, as a panel opening
      // beside it moves it, then holds still.
      const seenAt = Date.now();
      slide(host, (elapsed) => 300 - Math.min(400, elapsed) / 2, seenAt);
      act(() => {
        enter();
      });
      play(320);
      const moving = shown(host, ink);
      play(240);
      const justStill = shown(host, ink);
      play(140);
      const settled = shown(host, ink);
      play(sketchMs + 200);
      expect({
        moving,
        justStill,
        settled: settled.stephen,
        done: state(ink()),
      }).toStrictEqual({
        moving: { drawn: 0, stephen: false },
        justStill: { drawn: 0, stephen: false },
        settled: true,
        done: { drawn: sketchStrokes.length, finished: true },
      });
    }
  );

  it.each([8, 16])(
    "starts after 1.5 s when the sheet never holds still (%i ms frames)",
    async (interval) => {
      framesEvery(interval);
      const { host, ink } = await show();
      slide(host, (elapsed) => 300 - elapsed / 2, Date.now());
      act(() => {
        enter();
      });
      play(1400);
      const waiting = shown(host, ink);
      play(200);
      expect({ waiting, started: shown(host, ink).stephen }).toStrictEqual({
        waiting: { drawn: 0, stephen: false },
        started: true,
      });
    }
  );

  it("stops drawing when it leaves the page mid-play", async () => {
    await show();
    enterAndSettle();
    play(500);
    const playing = pendingFrames();
    act(() => {
      root?.unmount();
    });
    root = undefined;
    expect({ playing, left: pendingFrames() }).toStrictEqual({
      playing: 1,
      left: 0,
    });
  });

  it("finishes the sketch at once when reduced motion is switched on mid-play", async () => {
    const { ink } = await show();
    enterAndSettle();
    play(1000);
    const midway = state(ink());
    act(() => {
      setReduced(true);
    });
    expect({
      midwayFinished: midway.finished,
      now: { ...state(ink()), frames: pendingFrames() },
    }).toStrictEqual({
      midwayFinished: false,
      now: { drawn: sketchStrokes.length, finished: true, frames: 0 },
    });
  });
});
