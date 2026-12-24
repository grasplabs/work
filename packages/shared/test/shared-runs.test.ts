import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { inTurn, sharedRun } from "../src/shared-runs.ts";
import type { SharedRun, Turns } from "../src/shared-runs.ts";

// Work shared across the requests of an isolate (src/shared-runs.ts):
// pure scheduling, so tested on its own. Another request's work is an
// entry it notes its end on; a cancelled request's never notes one
// (workerd drops the rest of it), which an entry left as it is stands in
// for here.

/** How long the work here may take before it is taken for abandoned. */
const abandonAfterMs = 50;

const sleep = async (ms: number): Promise<void> => {
  const { promise, resolve } = Promise.withResolvers<null>();
  setTimeout(resolve, ms, null);
  await promise;
};

/** What `work` answers, every timer it waits on run in turn. */
const run = async <T>(work: Promise<T>): Promise<T> => {
  const [answer] = await Promise.all([work, vi.runAllTimersAsync()]);
  return answer;
};

/**
 * Holds the isolate for `ms`, as a busy machine may: no timer runs
 * meanwhile, and every one due runs only after it.
 */
const holdIsolate = (ms: number): void => {
  vi.setSystemTime(Date.now() + ms);
};

describe("work shared across requests", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("starts one replacement for an abandoned run, however many wait on it", async () => {
    // Another request's build, abandoned: it never notes an end, and its
    // time is up already. The replacement's time is long next to its own
    // wait, so the waiters share it however late their timers run.
    const longMs = 1000;
    const runs = new Map<string, SharedRun<string>>([
      ["build", { started: Date.now() - longMs, abandonAfterMs: longMs }],
    ]);
    let starts = 0;
    const start = async (): Promise<string> => {
      starts += 1;
      await sleep(10);
      return "rebuilt";
    };

    const answers = await run(
      Promise.all(
        Array.from(
          { length: 10 },
          async () => await sharedRun(runs, "build", longMs, start)
        )
      )
    );

    expect({
      starts,
      answers: new Set(answers),
      left: runs.size,
    }).toStrictEqual({ starts: 1, answers: new Set(["rebuilt"]), left: 0 });
  });

  it("starts one replacement however quickly it finishes, though each waiter's time runs out on its own", async () => {
    // Another request's build, abandoned: it never notes an end.
    const runs = new Map<string, SharedRun<string>>([
      ["build", { started: Date.now(), abandonAfterMs }],
    ]);
    let starts = 0;
    // Every waiter asks at once, while the build is still within its time,
    // so each waits on it, with a time of its own a moment longer than the
    // one before: theirs run out one after the other, after the first one's
    // replacement finished. One that asked only once that replacement had
    // finished and gone would be a new request, and start its own.
    const answers = await run(
      Promise.all(
        Array.from(
          { length: 10 },
          async (_, index) =>
            await sharedRun(
              runs,
              "build",
              abandonAfterMs + index * 5,
              async () => {
                starts += 1;
                return await Promise.resolve("rebuilt");
              }
            )
        )
      )
    );

    expect({
      starts,
      answers: new Set(answers),
      left: runs.size,
    }).toStrictEqual({ starts: 1, answers: new Set(["rebuilt"]), left: 0 });
  });

  it("shares a replacement that finished before a waiter came back to it, however late, rather than replacing it again", async () => {
    // Another request's build, abandoned: it never notes an end.
    const runs = new Map<string, SharedRun<string>>([
      ["build", { started: Date.now(), abandonAfterMs }],
    ]);
    let starts = 0;
    // The replacement holds the isolate past its own time, as a busy one
    // may: the other waiter's timer runs only once it finished, and then
    // finds every time it had past.
    const start = async (): Promise<string> => {
      starts += 1;
      holdIsolate(2 * abandonAfterMs);
      return await Promise.resolve("rebuilt");
    };

    const answers = await run(
      Promise.all(
        [1, 2].map(
          async () => await sharedRun(runs, "build", abandonAfterMs, start)
        )
      )
    );

    expect({ starts, answers }).toStrictEqual({
      starts: 1,
      answers: ["rebuilt", "rebuilt"],
    });
  });

  it("hands a replacement's failure to a waiter that came back to it late, rather than starting its own", async () => {
    // Another request's build, abandoned: it never notes an end.
    const runs = new Map<string, SharedRun<string>>([
      ["build", { started: Date.now(), abandonAfterMs }],
    ]);
    let starts = 0;
    // As above, but the replacement fails.
    const start = async (): Promise<string> => {
      starts += 1;
      holdIsolate(2 * abandonAfterMs);
      return await Promise.reject(new Error("The build failed."));
    };

    const answers = await run(
      Promise.all(
        [1, 2].map(
          async () =>
            await sharedRun(runs, "build", abandonAfterMs, start).catch(
              (error: unknown) => (error instanceof Error ? error.message : "?")
            )
        )
      )
    );

    expect({ starts, answers }).toStrictEqual({
      starts: 1,
      answers: ["The build failed.", "The build failed."],
    });
  });

  it("shares a run that settles in time, and hands its failure to every waiter", async () => {
    const runs = new Map<string, SharedRun<string>>();
    const running: SharedRun<string> = { started: Date.now(), abandonAfterMs };
    runs.set("build", running);
    let starts = 0;
    const waiting = Array.from(
      { length: 3 },
      async () =>
        await sharedRun(runs, "build", abandonAfterMs, async () => {
          starts += 1;
          await Promise.resolve();
          return "own";
        }).catch((error: unknown) =>
          error instanceof Error ? error.message : "?"
        )
    );
    running.outcome = { error: new Error("The build failed.") };

    await expect(run(Promise.all(waiting))).resolves.toStrictEqual([
      "The build failed.",
      "The build failed.",
      "The build failed.",
    ]);
    expect(starts).toBe(0);
  });

  it("starts no replacement for a waiter given up on while it waited, and leaves it to another", async () => {
    // Another request's build, abandoned: it never notes an end.
    const runs = new Map<string, SharedRun<string>>([
      ["build", { started: Date.now(), abandonAfterMs }],
    ]);
    let starts = 0;
    const start = async (): Promise<string> => {
      starts += 1;
      return await Promise.resolve("rebuilt");
    };
    const giveUp = new AbortController();
    const givenUp = sharedRun(
      runs,
      "build",
      abandonAfterMs,
      start,
      giveUp.signal
    );
    // Its lease lost while it waits on the abandoned build: at once, as a
    // pause here could, on a busy machine, outlast the build's time.
    giveUp.abort(new Error("lost its lease"));
    let first: string;
    try {
      first = await run(givenUp);
    } catch (error) {
      first = error instanceof Error ? error.message : String(error);
    }
    const startsThen = starts;
    // Another waiter still replaces the abandoned build, and shares it: at
    // once, as the build is past its time, with nothing left behind by the
    // one given up on for it to wait on first.
    const asked = sharedRun(runs, "build", abandonAfterMs, start);
    await vi.advanceTimersByTimeAsync(0);
    const startsAtOnce = starts;
    const other = await run(asked);
    expect({ first, startsThen, startsAtOnce, other, starts }).toStrictEqual({
      first: "lost its lease",
      startsThen: 0,
      startsAtOnce: 1,
      other: "rebuilt",
      starts: 1,
    });
  });

  it("drops abandoned work nobody asks for or waits on at the next call for any key, and keeps work still running", async () => {
    const runs = new Map<string, SharedRun<string>>();
    const now = Date.now();
    // Abandoned, and no longer waited on: started twice its own time ago.
    runs.set("gone", {
      started: now - 2 * abandonAfterMs - 1,
      abandonAfterMs,
    });
    // Abandoned, but a waiter may still be about to follow its link: for a
    // minute yet, however long the call below takes to look.
    runs.set("just abandoned", {
      started: now - 60_000 - 1,
      abandonAfterMs: 60_000,
    });
    // Within its own time, however short the caller's.
    runs.set("running", {
      started: now - 2 * abandonAfterMs - 1,
      abandonAfterMs: 60_000,
    });

    const answer = await run(
      sharedRun(runs, "other", 1, async () => {
        await Promise.resolve();
        return "own";
      })
    );

    expect({ answer, left: [...runs.keys()] }).toStrictEqual({
      answer: "own",
      left: ["just abandoned", "running"],
    });
  });
});

/** A read that takes a moment. */
const reading = async (): Promise<string> => {
  await sleep(1);
  return "read";
};

describe("work run in turn", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("never runs two turns at once, and runs each, in order", async () => {
    const turns: Turns = {};
    let running = 0;
    let most = 0;
    const order: number[] = [];
    const read = async (index: number): Promise<number> => {
      running += 1;
      most = Math.max(most, running);
      await sleep(10);
      order.push(index);
      running -= 1;
      return index;
    };

    const answers = await run(
      Promise.all(
        [1, 2, 3].map(
          async (index) =>
            await inTurn(
              turns,
              abandonAfterMs * 10,
              async () => await read(index)
            )
        )
      )
    );

    expect({ answers, order, most, left: turns.last }).toStrictEqual({
      answers: [1, 2, 3],
      order: [1, 2, 3],
      most: 1,
      left: undefined,
    });
  });

  it("takes a turn that never ends, as a cancelled request's, for abandoned once its time is up", async () => {
    const started = Date.now();
    const turns: Turns = {
      last: {
        endsBy: started + abandonAfterMs,
      },
    };

    const waited = await run(
      inTurn(
        turns,
        abandonAfterMs,
        async () => await Promise.resolve(Date.now() - started)
      )
    );

    expect(waited).toBe(abandonAfterMs);
  });

  it("starts the next turn once one fails", async () => {
    const turns: Turns = {};
    const failing = inTurn(turns, abandonAfterMs * 10, async () => {
      await sleep(5);
      throw new Error("The read failed");
    });
    const next = inTurn(turns, abandonAfterMs * 10, reading);

    await expect(
      run(Promise.allSettled([failing, next]))
    ).resolves.toStrictEqual([
      { status: "rejected", reason: new Error("The read failed") },
      { status: "fulfilled", value: "read" },
    ]);
  });
});
