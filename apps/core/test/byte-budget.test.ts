import { deadline } from "@grasp-os/shared/deadline";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { ByteBudget, leaseMs, lookAgainMs } from "../src/byte-budget.ts";

// The byte budget core reads package texts within (server-packages.ts):
// leases taken at once or looked for again until the taker's own
// deadline, no line, each lease ending when given back or by itself.
// Takers look again on timers of their own, faked here.

/** What `taking` came to: "taken", "never" for more than the whole budget, or the name of what it failed with. */
const outcomeOf = async (taking: Promise<unknown>): Promise<string> => {
  try {
    return (await taking) === undefined ? "never" : "taken";
  } catch (error) {
    return error instanceof Error ? error.name : "failed";
  }
};

describe("a byte budget", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("lets a taker that finds no room look until its own deadline and then gives up, nothing taken", async () => {
    const budget = new ByteBudget(10);
    const until = deadline(60_000);
    const held = await budget.take(7, until.signal);
    const limit = deadline(1000);
    const waiting = outcomeOf(budget.take(6, limit.signal));
    await vi.advanceTimersByTimeAsync(1000 + lookAgainMs);
    const gaveUp = await waiting;
    const freeAfter = budget.free;
    held?.();
    limit.clear();
    until.clear();

    expect({ gaveUp, freeAfter, free: budget.free }).toStrictEqual({
      gaveUp: "TimeoutError",
      freeAfter: 3,
      free: 10,
    });
  });

  it("frees by itself the room of a holder that never gives it back, once its lease is over", async () => {
    const budget = new ByteBudget(10);
    const until = deadline(60_000);
    // A holder whose request ended: it never runs its own clean-up.
    await budget.take(10, until.signal);
    const waiting = outcomeOf(budget.take(5, until.signal));
    await vi.advanceTimersByTimeAsync(leaseMs - lookAgainMs);
    const before = budget.free;
    await vi.advanceTimersByTimeAsync(2 * lookAgainMs);
    const taken = await waiting;
    until.clear();

    expect({ before, taken, free: budget.free }).toStrictEqual({
      before: 0,
      taken: "taken",
      free: 5,
    });
  });

  it("lets a small take through at once while a large one finds no room, and lets nobody wait on a taker that stopped looking", async () => {
    const budget = new ByteBudget(10);
    const until = deadline(60_000);
    const held = await budget.take(6, until.signal);
    // A taker whose request ended mid-wait: its own signal ends its looks,
    // as a context that is gone never runs its timer again.
    const gone = new AbortController();
    const stopped = outcomeOf(budget.take(8, gone.signal));
    const large = budget.take(8, until.signal);
    const small = await budget.take(3, until.signal);
    gone.abort(new Error("Its request ended."));
    held?.();
    small?.();
    await vi.advanceTimersByTimeAsync(lookAgainMs);
    const largeBack = await large;
    const freeWhileLargeHolds = budget.free;
    largeBack?.();
    until.clear();

    expect({
      stopped: await stopped,
      freeWhileLargeHolds,
      free: budget.free,
    }).toStrictEqual({ stopped: "Error", freeWhileLargeHolds: 2, free: 10 });
  });

  it("gives back a lease exactly once, however often its giver is called", async () => {
    const budget = new ByteBudget(10);
    const until = deadline(60_000);
    const first = await budget.take(6, until.signal);
    const second = await budget.take(4, until.signal);
    first?.();
    first?.();
    const freeAfter = budget.free;
    second?.();
    until.clear();

    expect({ freeAfter, free: budget.free }).toStrictEqual({
      freeAfter: 6,
      free: 10,
    });
  });

  it("answers at once that more than the whole budget never fits, never throwing for it", async () => {
    const budget = new ByteBudget(10);
    const until = deadline(60_000);
    const past = await outcomeOf(budget.take(11, until.signal));
    until.clear();

    expect({ past, free: budget.free }).toStrictEqual({
      past: "never",
      free: 10,
    });
  });
});
