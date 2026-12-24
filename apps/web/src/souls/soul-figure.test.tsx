// @vitest-environment happy-dom
import { stephen } from "@grasp-os/souls/design";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { SoulFigure } from "./soul-figure.tsx";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

/** A graphics card that is always ready, and a brush: both take whatever they are told. */
const card: object = new Proxy(
  {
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

describe(SoulFigure, () => {
  afterEach(() => {
    document.body.replaceChildren();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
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
});
