// @vitest-environment happy-dom
import type { EmptyIllustration } from "@grasp-os/ui/components/empty";
import { nothing } from "@grasp-os/ui/lib/utils";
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

import { EmptyOrb } from "./empty-orb.tsx";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

// Settle the lazy module before taking control of the browser's frames.
await import("./empty-orb-canvas.tsx");

// Read the actual software painter's pixels. The white eyes give the gaze
// and the first opaque row gives the height of a hop.
const measure = ({ data, width }: ImageData) => {
  let eyes = 0;
  let x = 0;
  let top = Infinity;
  for (let i = 0; i < data.length; i += 4) {
    if ((data[i + 3] ?? 0) > 240) {
      top = Math.min(top, Math.floor(i / 4 / width));
      if ((data[i] ?? 0) > 230) {
        eyes += 1;
        x += (i / 4) % width;
      }
    }
  }
  return { eyes, gaze: x / eyes, top };
};

const frames = new Map<number, FrameRequestCallback>();
const pictures: ReturnType<typeof measure>[] = [];
const disconnect = vi.fn<() => void>();
let requested = 0;
let observe: (entries: { isIntersecting: boolean }[]) => void;
let root: Root;
let layer: HTMLCanvasElement | undefined;
const ownContext: unknown = Reflect.get(
  HTMLCanvasElement.prototype,
  "getContext"
);

const context = (canvas: HTMLCanvasElement) => ({
  canvas,
  clearRect: nothing,
  createImageData: (width: number, height: number) => ({
    data: new Uint8ClampedArray(width * height * 4),
    width,
    height,
  }),
  putImageData: (data: ImageData) => pictures.push(measure(data)),
  createRadialGradient: () => ({ addColorStop: nothing }),
  drawImage: (source: HTMLCanvasElement) => {
    layer = source;
  },
  fillRect: nothing,
  restore: nothing,
  save: nothing,
  scale: nothing,
  translate: nothing,
});

const show = async (
  mood: EmptyIllustration | readonly EmptyIllustration[],
  preference = ""
) => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === preference,
    addEventListener: nothing,
    removeEventListener: nothing,
  }));
  await act(async () => {
    const moods = typeof mood === "string" ? [mood] : mood;
    root.render(moods.map((name) => <EmptyOrb key={name} mood={name} />));
    await Promise.resolve();
  });
};

const tick = (now: number) => {
  expect(frames.size).toBe(1);
  const due = [...frames.values()];
  frames.clear();
  for (const frame of due) {
    frame(now);
  }
  return pictures.at(-1);
};

describe(EmptyOrb, () => {
  beforeEach(() => {
    requested = 0;
    vi.stubGlobal("requestAnimationFrame", (frame: FrameRequestCallback) => {
      requested += 1;
      frames.set(requested, frame);
      return requested;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(answer: typeof observe) {
          observe = answer;
        }
        readonly observe = nothing;
        readonly disconnect = disconnect;
      }
    );
    Reflect.set(
      HTMLCanvasElement.prototype,
      "getContext",
      function getContext(this: HTMLCanvasElement, kind: string) {
        return kind === "2d" ? context(this) : null;
      }
    );
    const host = document.createElement("main");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    document.body.replaceChildren();
    vi.unstubAllGlobals();
    Reflect.set(HTMLCanvasElement.prototype, "getContext", ownContext);
    frames.clear();
    pictures.length = 0;
    layer = undefined;
    disconnect.mockClear();
  });

  it("holds a distinct decorative pose for every mood without requesting a frame under reduced motion", async () => {
    const moods = [
      "lost",
      "search",
      "nothing",
      "done",
      "offline",
      "broken",
      "locked",
    ] as const;
    await show(moods, "(prefers-reduced-motion: reduce)");
    expect(
      document.querySelectorAll('canvas[aria-hidden="true"]')
    ).toHaveLength(moods.length);
    expect(layer?.width).toBe(0);
    expect(pictures).toHaveLength(moods.length);
    expect(
      new Set(pictures.map((picture) => JSON.stringify(picture))).size
    ).toBe(moods.length);
    expect(requested).toBe(0);
  });

  it("uses a decorative system-colour face in forced colours", async () => {
    await show("lost", "(forced-colors: active)");
    const face = document.querySelector("svg");
    expect(face?.getAttribute("aria-hidden")).toBe("true");
    expect(face?.querySelector("circle")?.getAttribute("fill")).toBe(
      "CanvasText"
    );
    expect(face?.querySelector("path")?.getAttribute("stroke")).toBe("Canvas");
    expect(frames.size).toBe(0);
  });

  it.each(["lost", "search"] as const)(
    "looks left and then right when %s",
    async (mood) => {
      await show(mood);
      observe([{ isIntersecting: true }]);
      const front = tick(0);
      const left = tick(750);
      const right = tick(2650);
      expect(left?.gaze).toBeLessThan(front?.gaze ?? 0);
      expect(right?.gaze).toBeGreaterThan(front?.gaze ?? Infinity);
    }
  );

  it("hops with smiling eyes when the list is cleared", async () => {
    await show("done");
    observe([{ isIntersecting: true }]);
    const front = tick(0);
    const hop = tick(520);
    expect(hop?.top).toBeLessThan(front?.top ?? 0);
    expect(hop?.eyes).toBeLessThan(front?.eyes ?? 0);
  });

  it("pauses out of view, resumes in place and ignores queued callbacks after disposal", async () => {
    await show("nothing");
    observe([{ isIntersecting: true }]);
    tick(0);
    const before = tick(500);
    observe([{ isIntersecting: false }]);
    expect(frames.size).toBe(0);
    observe([{ isIntersecting: true }]);
    expect(tick(9000)).toStrictEqual(before);
    const [queued] = frames.values();
    act(() => {
      root.render(null);
    });
    expect(disconnect).toHaveBeenCalledOnce();
    expect(layer?.width).toBe(0);
    observe([{ isIntersecting: true }]);
    queued?.(9100);
    expect({ frames: frames.size, paints: pictures.length }).toStrictEqual({
      frames: 0,
      paints: 3,
    });
  });
});
