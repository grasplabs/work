// @vitest-environment happy-dom
import { setTimeout } from "node:timers/promises";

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
// Nothing here is laid out, so the log's sizes are the test's, and so is
// each step of the browser's glide.

const view = 600;
/** How tall each row is now: a guess, until it is drawn. */
let rows: number[] = [];
let resized: (() => void)[] = [];
let log: HTMLElement;
let stick: StickToBottom;
let disconnect: () => void;

const above = (at: number) =>
  rows.slice(0, at).reduce((sum, height) => sum + height, 0);

/** Has `row` stand where row `at` is, drawn whether in view or not. */
const stands = (row: Element, at: number) => {
  const bounds = () => new DOMRect(0, above(at) - log.scrollTop, 700, rows[at]);
  vi.spyOn(row, "getBoundingClientRect").mockImplementation(bounds);
  vi.spyOn(row, "getClientRects").mockReturnValue(
    Object.assign(row.getClientRects(), [bounds()])
  );
};

const frames = async () => {
  await setTimeout(60);
};

/** The browser's glide, or the reader, takes the log to `top`. */
const steps = async (top: number) => {
  log.scrollTop = top;
  log.dispatchEvent(new Event("scroll"));
  await frames();
};

/** Row `at` turns out this tall. */
const measured = async (at: number, height: number) => {
  rows[at] = height;
  for (const hear of resized) {
    hear();
  }
  await frames();
};

const key = (name: string, target: Element = log) => {
  target.dispatchEvent(
    new KeyboardEvent("keydown", { key: name, bubbles: true })
  );
};

describe("the way to the top of a long chat", () => {
  beforeEach(async () => {
    rows = Array.from({ length: 20 }, () => 100);
    resized = [];
    log = document.createElement("div");
    const content = document.createElement("div");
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
    for (const [at, row] of [...content.children].entries()) {
      stands(row, at);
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
    await frames();
  });

  afterEach(() => {
    disconnect();
    document.body.replaceChildren();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("is left to the browser once Home is pressed, whatever the rows it passes measure", async () => {
    key("Home");
    await steps(1200);
    await measured(8, 400);
    const partWay = log.scrollTop;
    await steps(500);
    await measured(3, 300);

    expect({ partWay, further: log.scrollTop }).toStrictEqual({
      partWay: 1200,
      further: 500,
    });
  });

  it("ends at the top: what is read after it stays put while a row above it changes size", async () => {
    key("Home");
    await steps(700);
    await steps(0);
    await steps(1000);
    await measured(2, 250);

    expect(log.scrollTop).toBe(1150);
  });

  it("is over a second after a key that scrolled nothing, however the log is scrolled then", async () => {
    key("Home");
    await setTimeout(1200);
    await steps(900);
    await measured(2, 250);

    expect(log.scrollTop).toBe(1050);
  });

  it.each([
    ["a wheel", new WheelEvent("wheel", { deltaY: 1 })],
    ["a finger", new TouchEvent("touchstart")],
    ["PageUp", new KeyboardEvent("keydown", { key: "PageUp" })],
    ["End", new KeyboardEvent("keydown", { key: "End" })],
  ])(
    "is given up for %s, and what is read stays put again",
    async (_, input) => {
      key("Home");
      await steps(900);
      log.dispatchEvent(input);
      await measured(2, 250);

      expect(log.scrollTop).toBe(1050);
    }
  );

  it("goes back to following the end with End, as more is written", async () => {
    key("Home");
    await steps(900);
    key("End");
    await steps(1400);
    rows.push(300);
    await measured(0, 100);
    await setTimeout(400);

    expect({ ...stick.get(), top: log.scrollTop }).toStrictEqual({
      following: true,
      top: 1700,
    });
  });
});
