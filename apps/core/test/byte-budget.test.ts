import { deadline } from "@grasp-os/shared/deadline";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { ByteBudget } from "../src/byte-budget.ts";

// The byte budget core reads package texts within (server-packages.ts):
// taken in the order asked for, given back exactly once, and a waiter
// that gives up leaves nothing taken.

/** What `taking` came to: "taken", or the name of what it failed with. */
const outcomeOf = async (taking: Promise<unknown>): Promise<string> => {
  try {
    await taking;
    return "taken";
  } catch (error) {
    return error instanceof Error ? error.name : "failed";
  }
};

/** Lets every queued task run: what can settle without time has. */
const queueRun = async (): Promise<void> => {
  for (let turn = 0; turn < 20; turn += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one task turn after another
    await Promise.resolve();
  }
};

describe("a byte budget", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("gives out its bytes in the order they were asked for: a small take behind a large one waits its turn though it would fit", async () => {
    const budget = new ByteBudget(10);
    const order: string[] = [];
    const first = await budget.take(6);
    const large = (async () => {
      const giveBack = await budget.take(8);
      order.push("large");
      return giveBack;
    })();
    const small = (async () => {
      const giveBack = await budget.take(2);
      order.push("small");
      return giveBack;
    })();
    await queueRun();
    const waitingBefore = budget.waiting;
    first();
    const largeBack = await large;
    largeBack();
    const smallBack = await small;
    smallBack();

    expect({ waitingBefore, order, free: budget.free }).toStrictEqual({
      waitingBefore: 2,
      order: ["large", "small"],
      free: 10,
    });
  });

  it("gives back a take exactly once, however often its giver is called", async () => {
    const budget = new ByteBudget(10);
    const giveBack = await budget.take(4);
    const other = await budget.take(6);
    giveBack();
    giveBack();
    giveBack();
    const freeAfter = budget.free;
    other();

    expect({ freeAfter, free: budget.free }).toStrictEqual({
      freeAfter: 4,
      free: 10,
    });
  });

  it("lets a waiter whose time runs out leave the line with nothing taken, and serves the one behind it", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const budget = new ByteBudget(10);
    const held = await budget.take(7);
    const limit = deadline(1000);
    const timedOut = outcomeOf(budget.take(6, limit.signal));
    const behind = budget.take(3);
    await vi.advanceTimersByTimeAsync(1000);
    const left = await timedOut;
    const behindBack = await behind;
    const freeWhileBehindHolds = budget.free;
    behindBack();
    held();
    limit.clear();

    expect({
      left,
      freeWhileBehindHolds,
      waiting: budget.waiting,
      free: budget.free,
    }).toStrictEqual({
      left: "TimeoutError",
      freeWhileBehindHolds: 0,
      waiting: 0,
      free: 10,
    });
  });

  it("refuses at once a take larger than the whole budget, which could never fit, and one already given up on", async () => {
    const budget = new ByteBudget(10);
    const past = await outcomeOf(budget.take(11));
    const stopped = new AbortController();
    stopped.abort(new Error("Gone"));
    const gone = await outcomeOf(budget.take(1, stopped.signal));

    expect({ past, gone, free: budget.free }).toStrictEqual({
      past: "RangeError",
      gone: "Error",
      free: 10,
    });
  });
});
