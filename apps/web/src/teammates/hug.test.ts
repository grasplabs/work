// @vitest-environment happy-dom
import { designOf, stephen } from "@grasp-os/souls/design";
import { mountFigure } from "@grasp-os/souls/draw";
import type { Figure } from "@grasp-os/souls/draw";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { startHug } from "./hug.ts";

// Stephen's hug on a line of real figures: who takes part, that each is back
// on its own canvas after it, what ends it early, and whom a press goes to
// meanwhile. The test is the clock, and the graphics card is one that takes
// everything and draws nothing.

const FRAME = 1000 / 60;
/** The line's own size, and how large each figure's square is in it. */
const line = { left: 0, top: 200, width: 1200, height: 380 };
const SIDE = 240;

const card: unknown = new Proxy(
  {},
  {
    get: (_, name) => {
      if (name === "canvas") {
        return document.createElement("canvas");
      }
      // Its constants are numbers.
      if (typeof name === "string" && /^[A-Z\d_]+$/u.test(name)) {
        return 1;
      }
      if (name === "isContextLost") {
        return () => false;
      }
      return name === "getExtension" ? () => null : () => 4;
    },
  }
);
const page = {
  setTransform: vi.fn<() => void>(),
  drawImage: vi.fn<() => void>(),
};

/** Everything watched is in view, and as large as it says. */
class Watch {
  readonly tell: (seen: object[], watch: Watch) => void;
  constructor(tell: (seen: object[], watch: Watch) => void) {
    this.tell = tell;
  }
  observe(target: Element) {
    setTimeout(() => {
      this.tell(
        [
          {
            target,
            isIntersecting: true,
            intersectionRatio: 1,
            contentRect: { width: SIDE, height: SIDE },
          },
        ],
        this
      );
    }, 0);
  }
  unobserve() {
    return this;
  }
  disconnect() {
    return this;
  }
}

const boxOf = (left: number, top: number, width: number, height: number) =>
  // happy-dom's own takes no part in a layout that isn't there.
  new DOMRect(left, top, width, height);

let figures: Figure[] = [];
let scroller: HTMLElement;
const opened = vi.fn<(who: string) => void>();
const ended = vi.fn<() => void>();

const designs = {
  finn: designOf({ shape: "oval", hue: "espresso" }),
  mila: designOf({ shape: "orb", hue: "amber" }),
  noor: designOf({ shape: "drop", hue: "leaf" }),
  stephen,
};
type Who = keyof typeof designs;

/** So many frames of the page, or fewer: in each every figure is stepped, and what they ask for is painted. Says how many went by. */
const pass = async (frames: number, until?: () => boolean): Promise<number> => {
  if (frames === 0 || until?.() === true) {
    return 0;
  }
  for (const figure of figures) {
    figure.step(FRAME / 1000);
  }
  // They are painted once all who run in this frame have asked.
  await vi.advanceTimersByTimeAsync(FRAME);
  return 1 + (await pass(frames - 1, until));
};

/** Stands these beside each other, each with its middle so far to the right. */
const stand = async (who: readonly (readonly [Who, number])[]) => {
  scroller = document.createElement("div");
  scroller.getBoundingClientRect = () =>
    boxOf(line.left, line.top, line.width, line.height);
  Object.defineProperty(scroller, "clientWidth", { value: line.width });
  const list = document.createElement("ul");
  scroller.append(list);
  document.body.append(scroller);
  figures = who.map(([id, x]) => {
    const place = document.createElement("li");
    place.dataset.place = id;
    place.innerHTML = `<a href="#${id}"><span style="width: ${SIDE}px"><canvas></canvas></span><span data-part="words">${id}</span></a>`;
    place.querySelector("a")?.addEventListener("click", (event) => {
      event.preventDefault();
      opened(id);
    });
    const at = () => boxOf(x - SIDE / 2, line.top + 60, SIDE, SIDE);
    list.append(place);
    const canvas = place.querySelector("canvas") ?? new HTMLCanvasElement();
    place.getBoundingClientRect = at;
    const host = canvas.parentElement;
    if (host !== null) {
      host.getBoundingClientRect = at;
    }
    return mountFigure(canvas, designs[id]);
  });
  // Until each is drawn: they are made ready one after the other.
  await pass(300, () => figures.every(({ drawn }) => drawn));
};
let playing: ReturnType<typeof startHug> = null;
const hug = (awake: readonly Who[], asleep: readonly Who[] = []) => {
  playing = startHug(scroller, {
    awake: new Set(awake),
    asleep: new Set(asleep),
    stephen: "stephen",
    ended,
  });
  return playing;
};
/** Who has left its own canvas. */
const out = (): string[] =>
  Object.keys(designs).filter(
    (who) =>
      scroller.querySelector<HTMLElement>(`[data-place=${who}] canvas`)?.style
        .visibility === "hidden"
  );
/** The picture they are all in, over the line. */
const picture = () => scroller.querySelector(":scope > canvas");
const four = [
  ["finn", 160],
  ["stephen", 460],
  ["mila", 760],
  ["noor", 1040],
] as const;

/** A click on the line, so far to the right, that lands on no link. */
const press = (x: number) => {
  scroller.querySelector("ul")?.dispatchEvent(
    new MouseEvent("click", {
      bubbles: true,
      clientX: x,
      clientY: line.top + 60 + SIDE / 2,
    })
  );
};

describe("Stephen's hug", () => {
  beforeEach(() => {
    vi.useFakeTimers({
      toFake: [
        "requestAnimationFrame",
        "cancelAnimationFrame",
        "performance",
        "setTimeout",
        "clearTimeout",
      ],
    });
    vi.stubGlobal("IntersectionObserver", Watch);
    vi.stubGlobal("ResizeObserver", Watch);
    // Of all canvases only the one over the line is measured: as large as it is told to be, and it ends with the line.
    vi.spyOn(
      HTMLCanvasElement.prototype,
      "getBoundingClientRect"
    ).mockImplementation(function measured(this: HTMLCanvasElement) {
      const [width, height] = [this.style.width, this.style.height].map(
        Number.parseFloat
      );
      return boxOf(
        line.left,
        line.top + line.height - (height ?? 0),
        width ?? 0,
        height ?? 0
      );
    });
    // What fades here fades for as long as it says.
    vi.spyOn(HTMLElement.prototype, "animate").mockImplementation(
      (_, options) => {
        const fade = new EventTarget();
        const ms = typeof options === "number" ? options : options?.duration;
        setTimeout(() => {
          fade.dispatchEvent(new Event("finish"));
        }, Number(ms));
        // SAFETY: only its end is listened for.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
        return fade as Animation;
      }
    );
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
      // SAFETY: the painter asks no more of either than what is there.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
      ((kind: string) => (kind === "webgl2" ? card : page)) as never
    );
  });
  afterEach(() => {
    playing?.stop();
    for (const figure of figures) {
      figure.stop();
    }
    document.body.replaceChildren();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    opened.mockReset();
    ended.mockReset();
  });

  it("has all who are awake come to him, and stand where they stood once it is over", async () => {
    await stand(four);
    expect(hug(["finn", "stephen", "mila"], ["noor"])).not.toBeNull();
    await pass(300, () => out().length > 0);
    // Who is asleep sleeps on.
    expect(out()).toStrictEqual(["finn", "mila", "stephen"]);
    const frames = await pass(900, () => ended.mock.calls.length > 0);
    // It takes about six seconds.
    expect(Math.abs((frames * FRAME) / 1000 - 6.5)).toBeLessThan(1.5);
    expect(out()).toStrictEqual([]);
    expect(picture()).toBeNull();
  });

  it("begins only with him, and with somebody to hug who shows whole", async () => {
    await stand([
      ["finn", 40],
      ["stephen", 600],
      ["mila", 900],
    ]);
    // Finn stands half out of the line.
    expect(hug(["finn", "stephen"])).toBeNull();
    expect(hug(["finn", "mila"])).toBeNull();
    expect(picture()).toBeNull();
    expect(hug(["finn", "stephen", "mila"])).not.toBeNull();
  });

  it("lets everyone go home softly at a key", async () => {
    await stand(four);
    hug(["finn", "stephen", "mila", "noor"]);
    await pass(300, () => out().length > 0);
    await pass(120);
    expect(out()).toHaveLength(4);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));
    const frames = await pass(120, () => ended.mock.calls.length > 0);
    expect(frames * FRAME).toBeLessThan(500);
    expect(out()).toStrictEqual([]);
    expect(picture()).toBeNull();
  });

  it("has everyone home at once when it is stopped, and can be done again", async () => {
    await stand(four);
    const first = hug(["finn", "stephen", "mila", "noor"]);
    await pass(300, () => out().length > 0);
    first?.stop();
    const frames = await pass(120, () => ended.mock.calls.length > 0);
    expect(frames).toBeLessThan(4);
    expect(out()).toStrictEqual([]);

    hug(["finn", "stephen", "mila", "noor"]);
    await pass(300, () => out().length > 0);
    expect(out()).toHaveLength(4);
  });

  it("takes a press to whoever is drawn there, not to whose place it is", async () => {
    await stand(four);
    hug(["finn", "stephen", "mila", "noor"]);
    await pass(300, () => out().length > 0);
    // They hold each other in the middle: at its end nobody is left.
    await pass(170);
    press(1040);
    expect(opened).not.toHaveBeenCalled();

    await pass(120, () => ended.mock.calls.length > 0);
    hug(["finn", "stephen", "mila", "noor"]);
    await pass(300, () => out().length > 0);
    await pass(170);
    // Stephen's place it is, but Finn has come to stand before him there.
    press(460);
    expect(opened.mock.calls).toStrictEqual([["finn"]]);
  });

  it("ends once, and at once, where it is stopped while they go home", async () => {
    await stand(four);
    const first = hug(["finn", "stephen", "mila", "noor"]);
    await pass(300, () => out().length > 0);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));
    await pass(4);
    first?.stop();
    expect(out()).toStrictEqual([]);
    expect(picture()).toBeNull();
    // Their picture would have been gone by now.
    await pass(30);
    expect(ended).toHaveBeenCalledOnce();
  });

  it.each(["it", "the figures"])(
    "ends where the page goes away at a press, %s first",
    async (first) => {
      await stand(four);
      const all = hug(["finn", "stephen", "mila", "noor"]);
      await pass(300, () => out().length > 0);
      press(460);
      const goes = [
        () => {
          all?.stop();
        },
        () => {
          for (const figure of figures) {
            figure.stop();
          }
        },
      ];
      for (const go of first === "it" ? goes : goes.toReversed()) {
        go();
      }
      expect(picture()).toBeNull();
      await pass(30);
      expect(ended).toHaveBeenCalledOnce();
    }
  );

  it("ends where one of them leaves the line, and hears no key or press after it", async () => {
    await stand(four);
    hug(["finn", "stephen", "mila", "noor"]);
    await pass(300, () => out().length > 0);
    scroller.querySelector("[data-place=mila]")?.remove();
    figures[2]?.stop();
    await vi.advanceTimersByTimeAsync(0);
    expect(out()).toStrictEqual([]);
    expect(picture()).toBeNull();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));
    press(460);
    await pass(30);
    expect(ended).toHaveBeenCalledOnce();
    expect(opened).not.toHaveBeenCalled();
  });
});
