// @vitest-environment happy-dom
import { createStickToBottom } from "@grasp-os/ui/lib/stick-to-bottom";
import type { StickToBottom } from "@grasp-os/ui/lib/stick-to-bottom";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

// Home in a long chat: the browser glides to the top past rows not drawn
// yet, each of which turns out taller than guessed as it comes into view.
// Nothing here is laid out, so the log's sizes are the test's, and so are
// the clock, each frame and each step of the browser's glide.

const view = 600;
const FRAME = 16;
/** How tall each row is now: a guess, until it is drawn. */
let rows: number[] = [];
let resized: (() => void)[] = [];
let log: HTMLElement;
let content: HTMLElement;
let stick: StickToBottom;
let disconnect: () => void;
let now = 0;
let nextFrame = 1;
let pending = new Map<number, FrameRequestCallback>();

const above = (at: number) =>
  rows.slice(0, at).reduce((sum, height) => sum + height, 0);

/** Has `row` stand where it sits in `content`, drawn whether in view or not. */
const stands = (row: Element) => {
  const bounds = () => {
    const at = [...content.children].indexOf(row);
    return new DOMRect(0, above(at) - log.scrollTop, 700, rows[at]);
  };
  vi.spyOn(row, "getBoundingClientRect").mockImplementation(bounds);
  vi.spyOn(row, "getClientRects").mockReturnValue(
    Object.assign(row.getClientRects(), [bounds()])
  );
};

/** Advances the clock by `ms` and runs every frame queued before it. */
const frame = (ms = FRAME) => {
  now += ms;
  const due = [...pending.values()];
  pending.clear();
  for (const run of due) {
    run(now);
  }
};

/** Runs frames until nothing is queued. */
const settle = (limit = 60) => {
  for (let count = 0; count < limit && pending.size > 0; count += 1) {
    frame();
  }
};

/** The browser's glide, or the reader, takes the log to `top`. */
const steps = (top: number, after = FRAME) => {
  now += after;
  log.scrollTop = top;
  log.dispatchEvent(new Event("scroll"));
  frame();
};

/** Row `at` turns out this tall. */
const measured = (at: number, height: number) => {
  rows[at] = height;
  for (const hear of resized) {
    hear();
  }
  frame();
};

/** Older rows come in above the ones already drawn. */
const prepend = (heights: number[]) => {
  rows.unshift(...heights);
  const added = heights.map(() => {
    const row = document.createElement("article");
    stands(row);
    return row;
  });
  content.prepend(...added);
  for (const hear of resized) {
    hear();
  }
  frame();
};

const key = (
  name: string,
  options: Omit<KeyboardEventInit, "key"> = {},
  target: Element = log
) => {
  target.dispatchEvent(
    new KeyboardEvent("keydown", { key: name, bubbles: true, ...options })
  );
};

describe("the way to the top of a long chat", () => {
  beforeEach(() => {
    now = 0;
    nextFrame = 1;
    pending = new Map();
    vi.spyOn(performance, "now").mockImplementation(() => now);
    vi.stubGlobal("requestAnimationFrame", (run: FrameRequestCallback) => {
      const id = nextFrame;
      nextFrame += 1;
      pending.set(id, run);
      return id;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => {
      pending.delete(id);
    });
    rows = Array.from({ length: 20 }, () => 100);
    resized = [];
    log = document.createElement("div");
    content = document.createElement("div");
    content.append(...rows.map(() => document.createElement("article")));
    log.append(content);
    document.body.append(log);
    vi.spyOn(log, "scrollHeight", "get").mockImplementation(() =>
      above(rows.length)
    );
    vi.spyOn(log, "clientHeight", "get").mockReturnValue(view);
    vi.spyOn(log, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 700, view)
    );
    for (const row of content.children) {
      stands(row);
    }
    vi.stubGlobal(
      "ResizeObserver",
      class extends ResizeObserver {
        constructor(heard: ResizeObserverCallback) {
          super(heard);
          resized.push(() => {
            heard([], this);
          });
        }
      }
    );
    stick = createStickToBottom();
    disconnect = stick.connect(log);
    frame();
  });

  afterEach(() => {
    disconnect();
    document.body.replaceChildren();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it.each<[string, string, Omit<KeyboardEventInit, "key">]>([
    ["Home", "Home", {}],
    ["Cmd+ArrowUp", "ArrowUp", { metaKey: true }],
  ])(
    "is left to the browser once %s is pressed, whatever the rows it passes measure",
    (_, name, options) => {
      key(name, options);
      steps(1200);
      measured(8, 400);
      const partWay = log.scrollTop;
      steps(500);
      measured(3, 300);

      expect({ partWay, further: log.scrollTop }).toStrictEqual({
        partWay: 1200,
        further: 500,
      });
    }
  );

  it("ends at the top: what is read after it stays put while a row above it changes size", () => {
    key("Home");
    steps(700);
    steps(0);
    steps(1000);
    measured(2, 250);

    expect(log.scrollTop).toBe(1150);
  });

  it.each<[string, string, Omit<KeyboardEventInit, "key">]>([
    ["Home", "Home", {}],
    ["Cmd+ArrowUp", "ArrowUp", { metaKey: true }],
  ])(
    "does not start when %s is pressed at the top, so prepending rows holds what is read",
    (_, name, options) => {
      key("Home");
      steps(0);
      key(name, options);
      prepend([100, 100, 100]);

      expect(log.scrollTop).toBe(300);
    }
  );

  it("is over a second after a key that scrolled nothing, however the log is scrolled then", () => {
    key("Home");
    now += 1000;
    steps(900);
    measured(2, 250);

    expect(log.scrollTop).toBe(1050);
  });

  it("is over a second after the last step on the way up", () => {
    key("Home");
    steps(1100);
    now += 900;
    steps(900);
    measured(2, 250);
    const stillOnTheWay = log.scrollTop;
    now += 1000;
    measured(2, 400);

    expect({ stillOnTheWay, afterTimeout: log.scrollTop }).toStrictEqual({
      stillOnTheWay: 900,
      afterTimeout: 1050,
    });
  });

  it.each<[string, () => Event]>([
    ["a wheel", () => new WheelEvent("wheel", { deltaY: 1 })],
    ["a finger", () => new TouchEvent("touchstart")],
    ["PageUp", () => new KeyboardEvent("keydown", { key: "PageUp" })],
    ["ArrowUp", () => new KeyboardEvent("keydown", { key: "ArrowUp" })],
    ["ArrowDown", () => new KeyboardEvent("keydown", { key: "ArrowDown" })],
    ["End", () => new KeyboardEvent("keydown", { key: "End" })],
  ])("is given up for %s, and what is read stays put again", (_, input) => {
    key("Home");
    steps(900);
    log.dispatchEvent(input());
    measured(2, 250);

    expect(log.scrollTop).toBe(1050);
  });

  it("is given up when the log scrolls down, and what is read stays put again", () => {
    key("Home");
    steps(900);
    steps(1000);
    measured(2, 250);

    expect(log.scrollTop).toBe(1150);
  });

  it("is given up on release, as for a jump to a question above", () => {
    key("Home");
    steps(1200);
    stick.release();
    steps(700);
    measured(2, 250);

    expect(log.scrollTop).toBe(850);
  });

  it("is given up when following the end again through scrollToBottom", () => {
    key("Home");
    stick.scrollToBottom();
    content.children[0]?.dispatchEvent(
      new FocusEvent("focusin", { bubbles: true })
    );
    steps(900);
    measured(2, 250);

    expect(log.scrollTop).toBe(1050);
  });

  it("goes back to following the end with End, as more is written", () => {
    key("Home");
    steps(900);
    key("End");
    steps(1400);
    rows.push(300);
    measured(0, 100);
    settle();

    expect({ ...stick.get(), top: log.scrollTop }).toStrictEqual({
      following: true,
      top: 1700,
    });
  });
});
