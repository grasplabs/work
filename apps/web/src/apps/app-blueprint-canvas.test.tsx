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

  it("shows its sketch and the Orb as decoration, beside the words and controls it frames", async () => {
    setReduced(true);
    const { host } = await show();
    const sketch = host.querySelector("[data-slot=app-sketch]");
    expect({
      hidden: sketch?.getAttribute("aria-hidden"),
      orb: sketch?.querySelector("[data-slot=agent-orb]") !== null,
      hint: host.textContent.includes("Describe your app in chat."),
      control: host.querySelector("button")?.textContent,
    }).toStrictEqual({
      hidden: "true",
      orb: true,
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

  it("waits for the sheet to hold still before the Orb arrives, as the chat opening beside it moves the canvas", async () => {
    const { host, ink } = await show();
    const sketch = host.querySelector("[data-slot=app-sketch] svg");
    // The canvas slides left each frame, as a panel opening beside it moves it.
    let left = 300;
    vi.spyOn(sketch ?? host, "getBoundingClientRect").mockImplementation(() => {
      left = Math.max(100, left - 20);
      return DOMRect.fromRect({ x: left, y: 0, width: 500, height: 300 });
    });
    act(() => {
      enter();
    });
    play(160);
    const moving = {
      ...state(ink()),
      orb: host.querySelector("[data-slot=agent-orb]") !== null,
    };
    play(400);
    play(sketchMs);
    expect({
      moving,
      settled: state(ink()),
    }).toStrictEqual({
      moving: { drawn: 0, finished: false, orb: false },
      settled: { drawn: sketchStrokes.length, finished: true },
    });
  });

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
