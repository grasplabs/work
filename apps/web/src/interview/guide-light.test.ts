// @vitest-environment happy-dom
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { startLight } from "./guide-light.ts";

// The guide's light dims the window and keeps the control it is aimed at
// bright: the cutout takes the whole shade away there, however translucent
// the shade itself is.

interface Fill {
  operation: string;
  style: string;
  alpha: number;
}

/** A 2D context that keeps each `fill()` with the state it was drawn in. */
const recordingContext = () => {
  const fills: Fill[] = [];
  const context = {
    globalAlpha: 1,
    globalCompositeOperation: "source-over",
    fillStyle: "",
    setTransform: vi.fn<() => void>(),
    clearRect: vi.fn<() => void>(),
    fillRect: vi.fn<() => void>(),
    beginPath: vi.fn<() => void>(),
    roundRect: vi.fn<() => void>(),
    fill: () => {
      fills.push({
        operation: context.globalCompositeOperation,
        style: context.fillStyle,
        alpha: context.globalAlpha,
      });
    },
  };
  return { context, fills };
};

describe(startLight, () => {
  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance"],
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    document.body.replaceChildren();
  });

  it("erases the shade fully over the lit control, though the shade is translucent", () => {
    const { context, fills } = recordingContext();
    const canvas = document.createElement("canvas");
    Reflect.defineProperty(canvas, "clientWidth", { value: 800 });
    Reflect.defineProperty(canvas, "clientHeight", { value: 600 });
    Reflect.set(canvas, "getContext", (kind: string) =>
      kind === "2d" ? context : null
    );
    const target = document.createElement("button");
    Reflect.set(
      target,
      "getBoundingClientRect",
      () => new DOMRect(100, 100, 120, 32)
    );
    document.body.append(target);

    const light = startLight(
      canvas,
      () => ({ mark: "rgb(0, 200, 150)", shade: "rgba(0, 0, 0, 0.4)" }),
      false
    );
    light.aim(target);
    // Two seconds of frames: long enough for the dim and the cutout to settle.
    vi.advanceTimersByTime(2000);
    light.stop();

    const cutouts = fills.filter(
      ({ operation }) => operation === "destination-out"
    );
    expect(cutouts.length).toBeGreaterThan(0);
    for (const cutout of cutouts) {
      expect(cutout.style).toBe("#000");
    }
    expect(cutouts.at(-1)?.alpha).toBe(1);
  });
});
