import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { deadline, idleDeadline, withinTime } from "../src/deadline.ts";

/** What a race ends with: its value, or what it was rejected with. */
const outcomeOf = async <T>(race: Promise<T>) => {
  try {
    return { value: await race };
  } catch (error) {
    return {
      error: error instanceof Error ? [error.name, error.message] : error,
    };
  }
};

describe("racing work against a deadline", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("answers with the work when it ends in time", async () => {
    const race = outcomeOf(
      withinTime(async () => await Promise.resolve(7), 1000)
    );

    await expect(race).resolves.toStrictEqual({ value: 7 });
  });

  it("rejects with a TimeoutError once the time is up, whatever the work does after", async () => {
    const work = Promise.withResolvers<number>();
    const race = outcomeOf(withinTime(async () => await work.promise, 1000));

    await vi.advanceTimersByTimeAsync(1000);
    work.reject(new Error("too late"));

    await expect(race).resolves.toStrictEqual({
      error: ["TimeoutError", "The work took too long"],
    });
  });

  it("tells the work to stop once the time is up, and leaves it alone when it ended in time", async () => {
    const signals: AbortSignal[] = [];
    const slow = outcomeOf(
      withinTime(async (signal) => {
        signals.push(signal);
        return await Promise.withResolvers<number>().promise;
      }, 1000)
    );
    await withinTime(async (signal) => {
      signals.push(signal);
      return await Promise.resolve(7);
    }, 1000);

    await vi.advanceTimersByTimeAsync(1000);
    await slow;

    expect(signals.map(({ aborted }) => aborted)).toStrictEqual([true, false]);
  });

  it("rejects with the caller's reason when the caller aborts first", async () => {
    const caller = new AbortController();
    const work = Promise.withResolvers<number>();
    const race = outcomeOf(
      withinTime(async () => await work.promise, 1000, caller.signal)
    );

    caller.abort(new Error("erased"));

    await expect(race).resolves.toStrictEqual({
      error: ["Error", "erased"],
    });
  });
});

describe("a deadline inside another's", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // A caller's own deadline (the Brain's item time) inside which a callee
  // sets its own, longer one (the model gateway's): the callee tells time
  // running out from a cancel by the reason its caller's signal gives.
  it("says time ran out when the outer one's time is up first", async () => {
    const outer = deadline(1000);
    const inner = deadline(5000, outer.signal);

    await vi.advanceTimersByTimeAsync(1000);
    const reason: unknown = inner.signal.reason;
    const stopped = inner.stopped();
    inner.clear();
    outer.clear();

    expect({
      stopped,
      reason: reason instanceof DOMException ? reason.name : reason,
    }).toStrictEqual({ stopped: "timeout", reason: "TimeoutError" });
  });

  it("says a cancel is a cancel when the outer one is cancelled", () => {
    const caller = new AbortController();
    const outer = deadline(1000, caller.signal);
    const inner = deadline(5000, outer.signal);

    caller.abort();
    const stopped = { outer: outer.stopped(), inner: inner.stopped() };
    inner.clear();
    outer.clear();

    expect(stopped).toStrictEqual({ outer: "cancelled", inner: "cancelled" });
  });

  it("says time ran out when the outer one went quiet too long", async () => {
    const outer = idleDeadline(1000, 60_000);
    const inner = deadline(5000, outer.signal);

    await vi.advanceTimersByTimeAsync(1000);
    const stopped = inner.stopped();
    inner.clear();
    outer.clear();

    expect(stopped).toBe("timeout");
  });
});

describe("a deadline that waits for silence", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("ends work that goes quiet for its idle time, as time running out", async () => {
    const caller = new AbortController();
    const limit = idleDeadline(1000, 60_000, caller.signal);

    await vi.advanceTimersByTimeAsync(999);
    const before = { stopped: limit.stopped(), silent: limit.silent() };
    await vi.advanceTimersByTimeAsync(1);
    const atQuiet = { stopped: limit.stopped(), silent: limit.silent() };
    caller.abort();

    expect({
      before,
      atQuiet,
      afterCancel: { stopped: limit.stopped(), silent: limit.silent() },
    }).toStrictEqual({
      before: { stopped: undefined, silent: false },
      atQuiet: { stopped: "timeout", silent: true },
      afterCancel: { stopped: "timeout", silent: true },
    });
    expect(limit.signal.aborted).toBeTruthy();
    limit.clear();
  });

  it("lets work that keeps making progress run long past its idle time", async () => {
    const limit = idleDeadline(1000, 60_000);

    for (let tick = 0; tick < 10; tick += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one moment after another
      await vi.advanceTimersByTimeAsync(900);
      limit.touch();
    }

    expect(limit.stopped()).toBeUndefined();
    limit.clear();
  });

  it("ends work at its ceiling however much progress it makes", async () => {
    const limit = idleDeadline(1000, 5000);

    for (let tick = 0; tick < 10; tick += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one moment after another
      await vi.advanceTimersByTimeAsync(500);
      limit.touch();
    }
    const atCeiling = { stopped: limit.stopped(), silent: limit.silent() };
    await vi.advanceTimersByTimeAsync(1000);

    expect({
      atCeiling,
      afterQuiet: { stopped: limit.stopped(), silent: limit.silent() },
    }).toStrictEqual({
      atCeiling: { stopped: "timeout", silent: false },
      afterQuiet: { stopped: "timeout", silent: false },
    });
    limit.clear();
  });

  it("says a caller's cancel is a cancel, and leaves no timer once cleared", () => {
    const caller = new AbortController();
    const limit = idleDeadline(1000, 5000, caller.signal);

    caller.abort();
    const stopped = limit.stopped();
    const silent = limit.silent();
    limit.clear();

    expect({ stopped, silent, timers: vi.getTimerCount() }).toStrictEqual({
      stopped: "cancelled",
      silent: false,
      timers: 0,
    });
  });

  it("says a caller's own time running out is not silence", async () => {
    const outer = deadline(500);
    const limit = idleDeadline(1000, 5000, outer.signal);

    await vi.advanceTimersByTimeAsync(500);
    const atOuter = { stopped: limit.stopped(), silent: limit.silent() };
    await vi.advanceTimersByTimeAsync(1000);

    expect({
      atOuter,
      afterQuiet: { stopped: limit.stopped(), silent: limit.silent() },
    }).toStrictEqual({
      atOuter: { stopped: "timeout", silent: false },
      afterQuiet: { stopped: "timeout", silent: false },
    });
    limit.clear();
    outer.clear();
  });
});
