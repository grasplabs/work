import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import {
  clearImmediate,
  clearInterval,
  clearTimeout,
  setImmediate,
  setInterval,
  setTimeout,
} from "../src/node/timers.ts";

// What stands in for Node.js's `timers` in a package's bundle (src/node/
// timers.ts), on a fake clock. The platform's own handle is a bare
// number, so a package written for Node.js that calls `unref()` on its
// timer would throw unless the handle answers Node.js's methods.

describe("a timer of Node.js's `timers` in a package's bundle", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("answers Node.js's methods, each returning the timer but `hasRef`, which says it keeps nothing running", () => {
    const fired: string[] = [];
    const timer = setTimeout(() => {
      fired.push("fired");
    }, 10);

    expect([timer.ref(), timer.unref(), timer.hasRef()]).toStrictEqual([
      timer,
      timer,
      false,
    ]);
    vi.advanceTimersByTime(10);
    expect(fired).toStrictEqual(["fired"]);
  });

  it("starts again from now when refreshed, fired or not", () => {
    const fired: number[] = [];
    const timer = setTimeout(() => {
      fired.push(Date.now());
    }, 10);
    const start = Date.now();

    vi.advanceTimersByTime(8);
    expect(timer.refresh()).toBe(timer);
    vi.advanceTimersByTime(8);
    expect(fired).toStrictEqual([]);
    vi.advanceTimersByTime(2);
    timer.refresh();
    vi.advanceTimersByTime(10);

    expect(fired).toStrictEqual([start + 18, start + 28]);
  });

  it("is cleared by its own clear, an interval too, after a refresh as well", () => {
    const fired: string[] = [];
    const timeout = setTimeout(() => {
      fired.push("timeout");
    }, 10);
    const interval = setInterval(() => {
      fired.push("interval");
    }, 4);
    const immediate = setImmediate(() => {
      fired.push("immediate");
    });

    vi.advanceTimersByTime(5);
    timeout.refresh();
    clearTimeout(timeout);
    clearInterval(interval);
    clearImmediate(immediate);
    vi.advanceTimersByTime(20);

    expect(fired).toStrictEqual(["immediate", "interval"]);
  });

  it("clears the platform's own handle as its clear does, an interval's by clearInterval", () => {
    const fired: string[] = [];
    const interval = globalThis.setInterval(() => {
      fired.push("interval");
    }, 4);
    const timeout = globalThis.setTimeout(() => {
      fired.push("timeout");
    }, 10);
    const clears = vi.spyOn(globalThis, "clearInterval");

    clearInterval(interval);
    clearTimeout(timeout);
    vi.advanceTimersByTime(20);

    expect({ fired, clears: clears.mock.calls }).toStrictEqual({
      fired: [],
      clears: [[interval]],
    });
  });
});
