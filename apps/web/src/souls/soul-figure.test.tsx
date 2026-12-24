// @vitest-environment happy-dom
import { stephen } from "@grasp-os/souls/design";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { SoulFigure } from "./soul-figure.tsx";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

/** What puts a picture on a canvas. */
const drawImage = vi.fn<() => void>();
/** A graphics card that is always ready, and a brush: both take whatever they are told. */
const card: object = new Proxy(
  {
    drawImage,
    getExtension: () => null,
    getImageData: (_x: number, _y: number, width: number, height: number) => ({
      data: new Uint8ClampedArray(4 * width * height),
    }),
    getParameter: () => 4096,
    getProgramParameter: () => true,
    isContextLost: () => false,
  },
  {
    get: (own, name): unknown => Reflect.get(own, name) ?? (() => card),
  }
);

/** A screen that shows its next frames only when told: `ms` apart, on the one clock there is. */
const screen = () => {
  let now = 1000;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  let waiting = new Map<number, FrameRequestCallback>();
  let id = 0;
  vi.stubGlobal("requestAnimationFrame", (call: FrameRequestCallback) => {
    id += 1;
    waiting.set(id, call);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (gone: number) => {
    waiting.delete(gone);
  });
  const showOne = async (ms: number) => {
    const due = waiting;
    waiting = new Map();
    now += ms;
    await act(async () => {
      for (const tick of due.values()) {
        tick(now);
      }
      await Promise.resolve();
    });
  };
  /** Shows up to `count` frames; how many there were before nothing asked for another. */
  return async (count: number, ms: number): Promise<number> => {
    let shown = 0;
    while (shown < count && waiting.size > 0) {
      // oxlint-disable-next-line no-await-in-loop -- one frame after the other
      await showOne(ms);
      shown += 1;
    }
    return shown;
  };
};

/** Those who watch where a box is and how large. */
const watching = new Set<() => void>();
/** Says at once that a box is on screen, as a watcher of either kind does, and again when told. */
class Watcher {
  readonly #tell: () => void;
  constructor(tell: (seen: { isIntersecting: boolean }[]) => void) {
    this.#tell = () => {
      tell([{ isIntersecting: true }]);
    };
  }
  observe() {
    watching.add(this.#tell);
    this.#tell();
  }
  disconnect() {
    watching.delete(this.#tell);
  }
}

/** Its box is laid out so wide. */
const sized = (wide: number) => {
  for (const name of ["clientWidth", "offsetWidth"] as const) {
    vi.spyOn(HTMLElement.prototype, name, "get").mockReturnValue(wide);
  }
};

describe(SoulFigure, () => {
  afterEach(() => {
    document.body.replaceChildren();
    drawImage.mockClear();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("stands still where so few frames come that the page would wait for each, and is tried again later", async () => {
    vi.stubGlobal("WebGL2RenderingContext", vi.fn());
    vi.stubGlobal("Path2D", vi.fn());
    Reflect.set(HTMLCanvasElement.prototype, "getContext", () => card);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(300);
    vi.stubGlobal("IntersectionObserver", Watcher);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const show = screen();
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    act(() => {
      root.render(<SoulFigure design={stephen} size="fill" />);
    });
    await act(async () => {
      await vi.dynamicImportSettled();
    });

    const quick = await show(200, 16);
    // A tab that was hidden for a minute, and a page busy for a moment after it.
    await show(1, 60_000);
    await show(1, 2000);
    await show(8, 200);
    const back = await show(200, 16);
    // Frames in a tab nobody sees say nothing.
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    const unseen = await show(50, 400);
    hidden.mockReturnValue(false);
    // One whole span: a frame to start from, and 45 after it.
    await show(46, 16);
    // The first long gap may be a pause; then come two spans of six.
    const slow = await show(12, 400);
    drawImage.mockClear();
    // Its last frame while it moves, and the one that finds its still picture drawn.
    const last = await show(200, 400);
    const pictures = drawImage.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600_000);
    });
    const later = await show(200, 16);
    act(() => {
      root.unmount();
    });

    expect({
      quick,
      back,
      unseen,
      slow,
      last,
      pictures,
      later,
    }).toStrictEqual({
      quick: 200,
      back: 200,
      unseen: 50,
      slow: 12,
      last: 2,
      pictures: 2,
      later: 200,
    });
  });

  it("is drawn whole, on a canvas as high as it is wide, whatever dots the screen has", async () => {
    vi.stubGlobal("WebGL2RenderingContext", vi.fn());
    vi.stubGlobal("Path2D", vi.fn());
    Reflect.set(HTMLCanvasElement.prototype, "getContext", () => card);
    // Under reduced motion it is drawn as it stands, on screen or not.
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    vi.spyOn(motion, "matches", "get").mockReturnValue(true);
    vi.spyOn(window, "matchMedia").mockReturnValue(motion);
    // It is made in the few milliseconds each frame has for it: on a clock that stands still, all at once.
    vi.spyOn(performance, "now").mockReturnValue(0);
    const width = vi.spyOn(HTMLElement.prototype, "clientWidth", "get");
    const drawnAt = async (side: number, dots: number) => {
      width.mockReturnValue(side);
      vi.stubGlobal("devicePixelRatio", dots);
      const host = document.createElement("div");
      document.body.append(host);
      const root = createRoot(host);
      const drawn = Promise.withResolvers<null>();
      act(() => {
        root.render(
          <SoulFigure
            design={stephen}
            onDrawn={() => {
              drawn.resolve(null);
            }}
            size="fill"
          />
        );
      });
      await act(async () => await drawn.promise);
      const canvas = host.querySelector("canvas");
      act(() => {
        root.unmount();
      });
      return [canvas?.width, canvas?.height];
    };
    // 300 is as wide as a new canvas is, which is only half as high.
    await expect(drawnAt(75, 4)).resolves.toStrictEqual([300, 300]);
    await expect(drawnAt(88, 1)).resolves.toStrictEqual([176, 176]);
  });

  it("is drawn anew where it holds still and its box changes size, and once each time", async () => {
    vi.stubGlobal("WebGL2RenderingContext", vi.fn());
    vi.stubGlobal("Path2D", vi.fn());
    vi.stubGlobal("devicePixelRatio", 1);
    vi.stubGlobal("ResizeObserver", Watcher);
    Reflect.set(HTMLCanvasElement.prototype, "getContext", () => card);
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    vi.spyOn(motion, "matches", "get").mockReturnValue(true);
    vi.spyOn(window, "matchMedia").mockReturnValue(motion);
    const show = screen();
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const shown = async () => {
      await act(async () => {
        await vi.dynamicImportSettled();
      });
      await show(20, 16);
      return [host.querySelector("canvas")?.width, drawImage.mock.calls.length];
    };

    sized(75);
    act(() => {
      root.render(<SoulFigure design={stephen} size="fill" />);
    });
    const first = await shown();
    sized(100);
    act(() => {
      for (const tell of watching) {
        tell();
      }
    });
    const larger = await shown();
    act(() => {
      root.unmount();
    });

    expect({ first, larger }).toStrictEqual({
      first: [150, 1],
      larger: [200, 2],
    });
  });
});
