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

    target.style.borderTopLeftRadius = "12px";
    target.style.borderTopRightRadius = "50%";
    target.style.borderBottomRightRadius = "8px";
    target.style.borderBottomLeftRadius = "4px";
    const light = startLight(canvas, () => "rgba(0, 0, 0, 0.4)", false);
    light.aim(target);
    // Two seconds of frames: long enough for the dim and the cutout to settle.
    vi.advanceTimersByTime(2000);
    expect(context.roundRect).toHaveBeenLastCalledWith(100, 100, 120, 32, [
      { x: 12, y: 12 },
      { x: 60, y: 16 },
      { x: 8, y: 8 },
      { x: 4, y: 4 },
    ]);
    // A pill at the same position changes the cutout without another aim.
    target.style.borderTopLeftRadius = "9999px";
    target.style.borderTopRightRadius = "9999px";
    target.style.borderBottomRightRadius = "9999px";
    target.style.borderBottomLeftRadius = "9999px";
    vi.advanceTimersByTime(32);
    light.stop();
    expect(context.roundRect).toHaveBeenLastCalledWith(
      100,
      100,
      120,
      32,
      Array.from({ length: 4 }, () => ({ x: 9999, y: 9999 }))
    );
    // The scrim is the only rectangle painted, including during transitions.
    expect(context.fillRect.mock.calls).toStrictEqual(
      fills.map(() => [0, 0, 800, 600])
    );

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
