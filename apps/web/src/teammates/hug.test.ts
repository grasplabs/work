// @vitest-environment happy-dom
import { supported } from "@grasp-os/souls/draw";
import type { Entrance } from "@grasp-os/souls/draw";
import { createHug } from "@grasp-os/souls/hug";
import type { Move } from "@grasp-os/souls/hug";
import { describe, expect, it, vi } from "vite-plus/test";

import { startHug } from "./hug.ts";

// Who stands where as Stephen hugs, and whom a press goes to meanwhile. The
// test is the clock that steps each figure, and the graphics card there isn't
// here one that takes everything.

/** What is drawn on the page's own canvases. */
const drawn = vi.fn<() => void>();
const card = new Proxy(
  {},
  {
    get: (_, name) => {
      if (name === "isContextLost") {
        return () => false;
      }
      return name === "getExtension" ? () => null : () => true;
    },
  }
);
Reflect.set(globalThis, "WebGL2RenderingContext", Object);
Reflect.set(
  HTMLCanvasElement.prototype,
  "getContext",
  function getContext(this: HTMLCanvasElement, kind: string) {
    if (kind === "webgl2") {
      return card;
    }
    let there = false;
    return {
      canvas: this,
      clearRect: vi.fn<() => void>(),
      drawImage: (from: HTMLCanvasElement, x: number, y: number) => {
        drawn();
        there = x <= 0 && y <= 0 && -x < from.width && -y < from.height;
      },
      // Every figure fills all of its canvas.
      getImageData: (_x: number, _y: number, w: number, h: number) => ({
        data: new Uint8ClampedArray(w * h * 4).fill(there ? 255 : 0),
      }),
    };
  }
);
supported();

const FRAME = 1 / 60;
type Shape = "bud" | "cairn" | "kite" | "peach";
const at = (x: number, soul: Shape) => ({
  soul,
  x,
  y: 300,
  w: 100,
  h: 200,
  square: 220,
});
const stephen = at(500, "cairn");
const four = [at(100, "peach"), at(300, "bud"), stephen, at(700, "kite")];

const arm = {
  shoulder: [200, 200],
  elbow: [190, 260],
  wrist: [200, 320],
  thick: 14,
} as const;
/** His arms along his sides. */
const lying: Parameters<NonNullable<Entrance["arms"]>>[0] = {
  arms: [arm, arm],
  tones: [],
  from: {
    px: 512,
    box: [0, 0, 512, 512],
    at: { x: 0, y: 0 },
    draw: vi.fn<() => void>(),
  },
};

const layer = () => {
  const canvas = document.createElement("canvas");
  Object.assign(canvas, { width: 1200, height: 400 });
  return canvas;
};
const start = (line: ReturnType<typeof at>[] = four) => {
  let moves: readonly Move[] = [];
  const end = vi.fn<() => void>();
  const { entrances, release, stop } = createHug({
    line,
    stephen,
    layers: [layer(), layer()],
    top: 70,
    sharp: 1,
    show: (now) => {
      moves = now;
    },
    end,
  });
  /** What each feels. */
  const felt = line.map(() => "calm");
  /** Whether each stood somewhere in every frame. */
  let sound = true;
  /** Steps the `i`th of them one frame. Whether it still takes part. */
  const step = (entrance: Entrance, i: number): boolean => {
    const pose = {
      x: 0,
      y: 0,
      sx: 1,
      sy: 1,
      bank: 0,
      lookX: 0,
      lookY: 0,
      gazeX: 0,
      roll: 0,
      openL: 1,
      openR: 1,
      lean: 0,
      ball: 0,
    };
    const counts = entrance.step(FRAME, pose, {
      arms: [vi.fn<() => void>(), vi.fn<() => void>()],
      feel: (name) => {
        felt[i] = name;
        return [1, 1, 1];
      },
    });
    sound &&= Object.values(pose).every(Number.isFinite);
    if (counts === null) {
      return false;
    }
    entrance.arms?.(lying, pose);
    return true;
  };
  /** Steps every figure for `seconds`. How many still take part. */
  const play = (seconds: number): number => {
    let on = 0;
    for (let t = 0; t < seconds; t += FRAME) {
      on = entrances.filter(step).length;
    }
    return on;
  };
  return {
    play,
    release,
    stop,
    end,
    felt,
    sound: () => sound,
    /** How far each stands from where it stood. */
    away: () => moves.map(({ x, y }) => Math.hypot(x, y)),
    /** Where each stands now. */
    places: () => line.map(({ x }, i) => x + (moves[i]?.x ?? 0)),
  };
};

const boxed = (element: HTMLElement, left: number, width: number) => {
  element.getBoundingClientRect = () => new DOMRect(left, 0, width, 300);
};

/** What the browser gives a press on `element` to, by the styles set on the page. */
const pressable = (element: HTMLElement | null): HTMLElement | null => {
  let from = element;
  while (from !== null && from.style.pointerEvents === "") {
    from = from.parentElement;
  }
  return from?.style.pointerEvents === "none"
    ? pressable(element?.parentElement ?? null)
    : element;
};

/** A line on the page: Ann, Stephen and Ben, each 300 px wide. */
const lineOnPage = () => {
  const scroller = document.createElement("div");
  const list = document.createElement("ul");
  scroller.append(list);
  document.body.replaceChildren(scroller);
  boxed(scroller, 0, 900);
  /** Whose link is clicked. */
  const heard: string[] = [];
  const souls = new Map<string, Shape>([
    ["ann", "peach"],
    ["stephen", "cairn"],
    ["ben", "bud"],
  ]);
  const links = [...souls.keys()].map((id, i) => {
    const place = document.createElement("li");
    place.dataset.place = id;
    const link = document.createElement("a");
    const canvas = document.createElement("canvas");
    const parts = ["figure", "ground", "words"].map((part) => {
      const element = document.createElement("span");
      element.dataset.part = part;
      return element;
    });
    link.append(canvas, ...parts);
    place.append(link);
    list.append(place);
    for (const element of [place, canvas, ...parts]) {
      boxed(element, i * 300, 300);
    }
    link.addEventListener("click", () => {
      heard.push(id);
    });
    return { link, canvas };
  });
  return {
    scroller,
    begin: (starts: typeof startHug) =>
      starts(scroller, {
        souls,
        stephen: "stephen",
        ended: vi.fn<() => void>(),
      }),
    /** The `i`th of them is drawn from `left` on now. */
    move: (i: number, left: number) => {
      const canvas = links[i]?.canvas;
      if (canvas) {
        boxed(canvas, left, 300);
      }
    },
    /** What stands on every element of the line in its own style. */
    styles: () =>
      [scroller, ...scroller.querySelectorAll<HTMLElement>("*")].map(
        ({ style }) => style.cssText
      ),
    /** A click in the middle of the `i`th place, on its name or over it: whom it opens. */
    press: (
      i: number,
      on: "figure" | "words",
      init: MouseEventInit = {}
    ): string[] => {
      heard.length = 0;
      pressable(
        links[i]?.link.querySelector<HTMLElement>(`[data-part=${on}]`) ?? null
      )?.dispatchEvent(
        new MouseEvent("click", {
          bubbles: true,
          cancelable: true,
          clientX: i * 300 + 150,
          clientY: 150,
          ...init,
        })
      );
      return [...heard];
    },
  };
};

const nextFrame = async () => {
  const { promise, resolve } = Promise.withResolvers<null>();
  requestAnimationFrame(() => {
    resolve(null);
  });
  await promise;
};

describe("Stephen's hug", () => {
  it("opens whose name is pressed, or who is drawn there now, and puts everything back", () => {
    const { begin, move, press, styles } = lineOnPage();
    const before = styles();
    const hug = begin(startHug);
    // Ben is drawn where Ann stood, and nobody where he did. Stephen stays.
    move(0, 1200);
    move(2, 0);
    const names = [0, 1, 2].map((i) => press(i, "words"));
    const figures = [0, 1, 2].map((i) => press(i, "figure"));
    const held = press(0, "figure", { metaKey: true });
    hug?.stop();
    expect({ names, figures, held }).toStrictEqual({
      names: [["ann"], ["stephen"], ["ben"]],
      figures: [["ben"], ["stephen"], []],
      held: [],
    });
    expect(styles()).toStrictEqual(before);
    expect(press(0, "figure")).toStrictEqual(["ann"]);
  });

  it("doesn't begin, and throws nothing, before there is anything to draw it on", async () => {
    vi.resetModules();
    const early = await import("./hug.ts");
    const { begin, scroller } = lineOnPage();
    expect(begin(early.startHug)).toBeNull();
    expect(scroller.getAttribute("style")).toBeNull();
  });

  it("brings everyone in the line together and back to where they stood", () => {
    const hug = start();
    expect(hug.play(3)).toBe(4);
    // They stood 600 px from the first to the last.
    expect(Math.max(...hug.places()) - Math.min(...hug.places())).toBeLessThan(
      300
    );
    hug.play(2.95);
    expect(Math.max(...hug.away())).toBeLessThan(2);
    expect(hug.play(0.1)).toBe(0);
    hug.play(1);
    expect(hug.end).toHaveBeenCalledOnce();
  });

  it.each([
    ["one alone", [stephen, at(700, "peach")]],
    [
      "a full line",
      Array.from({ length: 13 }, (_, i) =>
        i === 6 ? stephen : at(500 + (i - 6) * 110, i % 2 ? "bud" : "kite")
      ),
    ],
    ["one right at his middle", [at(300, "bud"), at(500, "peach"), stephen]],
  ])("does so with %s", (_, line) => {
    const hug = start(line);
    hug.play(5.95);
    expect(hug.sound()).toBeTruthy();
    expect(Math.max(...hug.away())).toBeLessThan(2);
    hug.play(0.1);
    expect(hug.end).toHaveBeenCalledOnce();
  });

  it("has everyone back at once when he lets go early", () => {
    const hug = start();
    hug.play(3);
    hug.release();
    hug.play(0.2);
    expect(hug.end).not.toHaveBeenCalled();
    hug.play(0.18);
    expect(Math.max(...hug.away())).toBeLessThan(2);
    expect(hug.play(0.05)).toBe(0);
    expect(hug.end).toHaveBeenCalledOnce();
  });

  it("leaves nothing to be drawn and everyone calm as it is taken away", async () => {
    const hug = start();
    drawn.mockClear();
    hug.play(2);
    await nextFrame();
    expect(drawn.mock.calls.length).toBeGreaterThan(0);
    expect(hug.felt).toContain("surprised");
    hug.play(FRAME);
    hug.stop();
    drawn.mockClear();
    await nextFrame();
    expect(drawn).not.toHaveBeenCalled();
    hug.play(FRAME);
    expect([hug.end.mock.calls.length, ...new Set(hug.felt)]).toStrictEqual([
      1,
      "calm",
    ]);
  });
});
