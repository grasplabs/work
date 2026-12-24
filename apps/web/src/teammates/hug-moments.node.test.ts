import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { nextHug, watchForHug } from "./hug-moments.ts";

// When Stephen hugs, by a clock and a chance of the test's own.

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

let random = 0;
const chance = { now: () => Date.now(), random: () => random };
let kept: number | undefined;
let quiet = true;
let played: number[] = [];

const watch = () =>
  watchForHug(chance, {
    kept: () => kept,
    keep: (moment) => {
      kept = moment;
    },
    quiet: () => quiet,
    play: () => {
      played.push(Date.now());
      kept = nextHug(chance);
    },
  });

describe("the moments Stephen hugs at", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: 0 });
    random = 0;
    kept = undefined;
    quiet = true;
    played = [];
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("comes a few minutes after the line is first seen, then two to six hours apart", () => {
    const end = watch();
    vi.advanceTimersByTime(2 * MINUTE);
    // The least it can be from now on, then the most.
    vi.advanceTimersByTime(2 * HOUR - MINUTE);
    random = 0.999;
    vi.advanceTimersByTime(9 * HOUR);
    end();
    const [first = 0, second = 0, third = 0, ...more] = played;
    expect(first).toBeGreaterThan(MINUTE);
    expect(first).toBeLessThan(2 * MINUTE);
    expect((second - first) / HOUR).toBeCloseTo(2, 1);
    expect((third - second) / HOUR).toBeCloseTo(6, 1);
    expect(more).toStrictEqual([]);
  });

  it("waits until the page has been quiet for a while, from the start each time it isn't", () => {
    kept = 0;
    quiet = false;
    const end = watch();
    vi.advanceTimersByTime(HOUR);
    quiet = true;
    vi.advanceTimersByTime(4 * SECOND);
    quiet = false;
    vi.advanceTimersByTime(SECOND);
    quiet = true;
    vi.advanceTimersByTime(4 * SECOND);
    expect(played).toStrictEqual([]);
    vi.advanceTimersByTime(2 * SECOND);
    end();
    expect(played).toHaveLength(1);
  });

  it("picks a new moment for one too far away, as after the clock was put back", () => {
    kept = 400 * HOUR;
    const end = watch();
    vi.advanceTimersByTime(2 * MINUTE);
    end();
    expect(played).toHaveLength(1);
  });

  it("plays no more once nobody watches", () => {
    kept = 0;
    watch()();
    vi.advanceTimersByTime(HOUR);
    expect(played).toStrictEqual([]);
  });
});
