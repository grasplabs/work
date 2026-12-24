// @vitest-environment happy-dom
import { act } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { at } from "./home-fixtures.ts";
import { closeHome, openHome, press, shutter } from "./home-harness.tsx";

// The Orb that waits at Home's closed shutter, by the pixels it paints:
// eyes that go where the pointer is, a press that never makes it jump, and
// no frame drawn that nobody sees, or that someone asked not to see. How
// it looks around and blinks by itself is home-orb-life.test.ts's.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

/** What a canvas does that no test here looks at. */
const canvasNoop = (): void => {
  // Only the Orb's own pixels are looked at.
};

interface PaintedStamp {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

/** Bright white eye pixel count and centroid in `stamp`. */
const eyeStatsOf = (stamp: PaintedStamp | null) => {
  if (stamp === null) {
    return { count: 0, meanX: 0, meanY: 0 };
  }
  const { data, width, height } = stamp;
  let count = 0;
  let sumX = 0;
  let sumY = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4;
      if (
        (data[i] ?? 0) > 235 &&
        (data[i + 1] ?? 0) > 235 &&
        (data[i + 2] ?? 0) > 235 &&
        (data[i + 3] ?? 0) > 200
      ) {
        count += 1;
        sumX += x;
        sumY += y;
      }
    }
  }
  return {
    count,
    meanX: count > 0 ? sumX / count : 0,
    meanY: count > 0 ? sumY / count : 0,
  };
};

/** Opens an empty Home with the Orb awake, on a clock and frames of the test's own. */
const openOrb = async () => {
  let painted: PaintedStamp | null = null;
  let paints = 0;
  let orbY = 0;
  let now = Date.parse(at);
  vi.spyOn(Date, "now").mockImplementation(() => now);

  const gradient = { addColorStop: canvasNoop };
  const fakeContext = (canvas: HTMLCanvasElement) => {
    let translateY = 0;
    return {
      canvas,
      globalAlpha: 1,
      globalCompositeOperation: "source-over",
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      lineJoin: "round",
      lineCap: "round",
      shadowBlur: 0,
      shadowOffsetY: 0,
      shadowColor: "",
      imageSmoothingQuality: "high",
      save: canvasNoop,
      restore: canvasNoop,
      translate: (_x: number, y: number) => {
        translateY = y;
      },
      scale: canvasNoop,
      rotate: canvasNoop,
      beginPath: canvasNoop,
      rect: canvasNoop,
      clip: canvasNoop,
      roundRect: canvasNoop,
      moveTo: canvasNoop,
      lineTo: canvasNoop,
      arc: canvasNoop,
      fill: canvasNoop,
      stroke: canvasNoop,
      fillRect: canvasNoop,
      clearRect: canvasNoop,
      setTransform: canvasNoop,
      drawImage: () => {
        orbY = translateY;
      },
      createRadialGradient: () => gradient,
      createLinearGradient: () => gradient,
      createImageData: (width: number, height: number) => ({
        data: new Uint8ClampedArray(width * height * 4),
        width,
        height,
      }),
      putImageData: (image: PaintedStamp) => {
        paints += 1;
        painted = image;
      },
    };
  };
  Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
    configurable: true,
    value(this: HTMLCanvasElement, kind: string) {
      return kind === "2d" ? fakeContext(this) : null;
    },
  });

  let frameAt = 1000;
  let nextFrame = 1;
  const frames = new Map<number, FrameRequestCallback>();
  vi.stubGlobal("requestAnimationFrame", (next: FrameRequestCallback) => {
    const id = nextFrame;
    nextFrame += 1;
    frames.set(id, next);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    frames.delete(id);
  });

  let reduced = false;
  const reducedListeners = new Set<(event: { matches: boolean }) => void>();
  const media = window.matchMedia.bind(window);
  vi.stubGlobal("matchMedia", (query: string) => {
    const result = media(query);
    if (query.includes("prefers-reduced-motion")) {
      Object.defineProperties(result, {
        matches: { configurable: true, get: () => reduced },
        addEventListener: {
          value: (_: string, hear: (event: { matches: boolean }) => void) => {
            reducedListeners.add(hear);
          },
        },
        removeEventListener: {
          value: (_: string, hear: (event: { matches: boolean }) => void) => {
            reducedListeners.delete(hear);
          },
        },
      });
    }
    return result;
  });

  // Out of sight as it opens, so the shutter is closed at once; then seen.
  let hidden = true;
  vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
  const setHidden = (next: boolean) => {
    hidden = next;
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
  };
  await openHome({
    items: [],
    accounts: [{ scope: "personal", status: "active" }],
  });
  const canvas = shutter()?.querySelector("canvas");
  const button = shutter()?.querySelector<HTMLButtonElement>(
    'button[aria-label="Grasp"]'
  );
  if (!canvas || !button) {
    throw new Error("Home shows no Orb");
  }
  vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 616, 320)
  );
  const framesOutOfSight = frames.size;
  setHidden(false);

  return {
    framesOutOfSight,
    /** The frames it asked for and hasn't drawn: none while it rests. */
    waitingFrames: () => frames.size,
    paints: () => paints,
    /** How high it stands: less is higher. */
    orbY: () => orbY,
    eyes: () => eyeStatsOf(painted),
    press: async () => {
      await press(button);
    },
    setHidden,
    setReduced: (next: boolean) => {
      reduced = next;
      act(() => {
        for (const hear of reducedListeners) {
          hear({ matches: next });
        }
      });
    },
    /** Lets `ms` go by for what goes by the clock. */
    pass: (ms: number) => {
      now += ms;
    },
    /** Lets `ms` go by in which the browser draws nothing. */
    skip: (ms: number) => {
      frameAt += ms;
    },
    draw: (count: number, msPerFrame = 40) => {
      for (let drawn = 0; drawn < count; drawn += 1) {
        const due = [...frames.values()];
        frames.clear();
        frameAt += msPerFrame;
        for (const run of due) {
          run(frameAt);
        }
      }
    },
  };
};

type Orb = Awaited<ReturnType<typeof openOrb>>;

const pointTo = (clientX: number, clientY: number) => {
  window.dispatchEvent(new PointerEvent("pointermove", { clientX, clientY }));
};

/** Draws until its eyes are closing by themselves, and says how far. */
const untilBlinking = (orb: Orb): number => {
  const open = orb.eyes().count;
  for (let drawn = 0; drawn < 150; drawn += 1) {
    orb.draw(1);
    const { count } = orb.eyes();
    if (count > 0 && count < open * 0.4) {
      return count;
    }
  }
  throw new Error("The Orb never blinked");
};

describe("the Orb at Home's shutter", () => {
  let getContext: PropertyDescriptor | undefined;

  beforeEach(() => {
    getContext = Object.getOwnPropertyDescriptor(
      HTMLCanvasElement.prototype,
      "getContext"
    );
  });

  afterEach(() => {
    closeHome();
    localStorage.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    if (getContext !== undefined) {
      Object.defineProperty(
        HTMLCanvasElement.prototype,
        "getContext",
        getContext
      );
    }
  });

  it("looks where the pointer is", async () => {
    const orb = await openOrb();

    pointTo(20, 269);
    orb.draw(12);
    const left = orb.eyes();
    pointTo(610, 269);
    orb.draw(12);
    const right = orb.eyes();
    pointTo(558, 10);
    orb.draw(12);
    const up = orb.eyes();

    expect(right.meanX).toBeGreaterThan(left.meanX + 3);
    expect(up.meanY).toBeLessThan(right.meanY - 2);
  });

  it("keeps its eyes closed when pressed in the middle of a blink, and opens them after", async () => {
    const orb = await openOrb();
    orb.draw(1);
    const blinking = untilBlinking(orb);

    await orb.press();
    const pressed = orb.eyes().count;
    orb.draw(40);

    expect(pressed).toBeLessThanOrEqual(blinking * 1.15);
    expect(orb.eyes().count).toBeGreaterThan(blinking * 1.8);
  });

  it("goes on from the height it is at when pressed again in the air", async () => {
    const orb = await openOrb();
    orb.draw(1);
    const onTheGround = orb.orbY();
    await orb.press();
    orb.pass(200);
    orb.draw(5);
    const inTheAir = orb.orbY();

    await orb.press();

    expect(inTheAir).toBeLessThan(onTheGround - 1);
    expect(Math.abs(orb.orbY() - inTheAir)).toBeLessThan(0.5);
  });

  it("draws nothing while the tab is out of sight, and goes on as it was when it is back", async () => {
    const orb = await openOrb();
    orb.draw(12);
    const before = { eyes: orb.eyes(), paints: orb.paints() };

    orb.setHidden(true);
    const waitingHidden = orb.waitingFrames();
    orb.skip(30_000);
    orb.draw(5);
    const paintsHidden = orb.paints() - before.paints;
    orb.setHidden(false);
    orb.draw(1);
    const back = orb.eyes();

    expect({
      framesOutOfSight: orb.framesOutOfSight,
      waitingHidden,
      paintsHidden,
      drawsAgain: orb.paints() > before.paints,
    }).toStrictEqual({
      framesOutOfSight: 0,
      waitingHidden: 0,
      paintsHidden: 0,
      drawsAgain: true,
    });
    expect(Math.abs(back.count - before.eyes.count)).toBeLessThanOrEqual(2);
    expect(back.meanX).toBeCloseTo(before.eyes.meanX, 0);
    expect(back.meanY).toBeCloseTo(before.eyes.meanY, 0);
  });

  it("stops moving once the person asks for less motion, and moves again when they no longer do", async () => {
    const orb = await openOrb();

    const awake = orb.waitingFrames();
    orb.setReduced(true);
    const less = orb.waitingFrames();
    orb.setReduced(false);

    expect({ awake, less, again: orb.waitingFrames() }).toStrictEqual({
      awake: 1,
      less: 0,
      again: 1,
    });
  });
});
