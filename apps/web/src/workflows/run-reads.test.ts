import { roleErrors } from "@grasp-os/shared/roles";
import type { WorkflowRunTold } from "@grasp-os/shared/workflow-resources";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import type { CoreConnection } from "../core/core-connection.ts";
import { CoreTimeoutError, timeoutMs } from "../core/core.ts";
import { followRunReads } from "./run-reads.ts";
import type { RunWatch } from "./run-reads.ts";

// Runs read as one (a run's page; a test's items, item-test.tsx): each is
// followed from the first read that finds it going until a read finds it
// ended, on one follow of its own the whole time, the others' left as they
// are; and what the page shows is current, or the page says it isn't. A
// follow that failed for good says so, and the next read that comes back
// follows that run anew. Core's `withSession` is the boundary, faked: each
// read answers the runs still going, and each follow is counted as it
// opens and as it is let go of, or is refused as core refuses one.

/** What a read finds: the runs still going. */
type Going = readonly string[];

/**
 * Follows runs, scripted: what each read finds, in turn, and which tries
 * to follow each run fail, with `refusal` (counted from 1).
 */
const scripted = (
  finds: readonly Going[],
  refused: Readonly<Record<string, readonly number[]>> = {},
  refusal: () => Error = () => roleErrors.create("role.forbidden")
) => {
  /** Reads begun, and reads the page took (`onRead`). */
  let begun = 0;
  let reads = 0;
  const readers = new Set<{ count: number; resolve: () => void }>();
  /** A read held on its way until the test lets it go. */
  let gate: PromiseWithResolvers<true> | undefined;
  const opens = new Map<string, number>();
  const releases = new Map<string, number>();
  const tellers = new Map<
    string,
    ((told: WorkflowRunTold) => void) & Disposable
  >();
  /** What the page said failed, and whether it says so now. */
  const failures: string[] = [];
  let failing = false;
  let failed = Promise.withResolvers<true>();
  const session = {
    read: async (): Promise<Going> => {
      const found = finds[Math.min(begun, finds.length - 1)] ?? [];
      begun += 1;
      await (gate?.promise ?? Promise.resolve());
      return found;
    },
  };
  const core = {
    withSession: async <T>(
      action: (on: typeof session) => Promise<T>
    ): Promise<T> => await action(session),
  };
  const watchOf =
    (runId: string): RunWatch =>
    async (_session, onTold) => {
      const tries = (opens.get(runId) ?? 0) + 1;
      opens.set(runId, tries);
      await Promise.resolve();
      if (refused[runId]?.includes(tries) === true) {
        throw refusal();
      }
      tellers.set(runId, onTold);
      return {
        release: async () => {
          releases.set(runId, (releases.get(runId) ?? 0) + 1);
          await Promise.resolve();
        },
        endedBy: async () => await Promise.resolve(null),
        [Symbol.dispose]: () => {
          // Nothing more held.
        },
      };
    };
  /** Resolves once the page took `count` reads. */
  const readTimes = async (count: number): Promise<void> => {
    if (reads >= count) {
      return;
    }
    const read = Promise.withResolvers<true>();
    readers.add({
      count,
      resolve: () => {
        read.resolve(true);
      },
    });
    await read.promise;
  };
  const reading = followRunReads(
    // SAFETY: a read and a follow reach only `withSession`, which this has.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- see SAFETY
    core as unknown as CoreConnection,
    (going: Going | undefined) =>
      new Map((going ?? []).map((runId) => [runId, watchOf(runId)])),
    // The fake core's session, which `withSession` hands it.
    async () => await session.read(),
    (going) => going.length === 0,
    () => {
      // Taken as a page takes it: whatever it follows or lets go of for
      // it is done by the time a test hears of it. Current: no failure.
      failing = false;
      reads += 1;
      for (const reader of readers) {
        if (reads >= reader.count) {
          readers.delete(reader);
          reader.resolve();
        }
      }
    },
    (reason) => {
      failing = true;
      failures.push(reason);
      failed.resolve(true);
    }
  );
  /** Run `runId` changed: core tells its follow, and the read ends. */
  const changed = async (runId: string): Promise<void> => {
    const count = reads + 1;
    tellers.get(runId)?.({});
    await readTimes(count);
  };
  /** Resolves once the page says something failed, from now on. */
  const failsNext = async (): Promise<void> => {
    await failed.promise;
    failed = Promise.withResolvers();
  };
  return {
    reading,
    readTimes,
    changed,
    failsNext,
    opens,
    releases,
    tellers,
    failures,
    holdReads: () => {
      gate = Promise.withResolvers();
    },
    letReadsGo: () => {
      gate?.resolve(true);
      gate = undefined;
    },
    state: () => ({ begun, reads, failing }),
  };
};

describe("runs read as one", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("follows each once while it goes, and lets go of each alone as it ends", async () => {
    const runs = scripted([["a", "b", "c"], ["b", "c"], ["c"], []]);
    await runs.readTimes(1);

    // Each change is read; then the next ends.
    await runs.changed("a");
    await runs.changed("b");
    await runs.changed("c");

    expect({
      opens: Object.fromEntries(runs.opens),
      releases: Object.fromEntries(runs.releases),
    }).toStrictEqual({
      opens: { a: 1, b: 1, c: 1 },
      releases: { a: 1, b: 1, c: 1 },
    });
  });

  it("says a follow failed for good, reads nothing for it, and follows that run anew with the next read that comes back", async () => {
    const runs = scripted([["a", "b"]], { a: [1] });
    await runs.readTimes(1);
    await runs.failsNext();
    // The failure read nothing by itself: it never loops.
    const afterFailure = runs.state();

    await runs.changed("b");

    expect({
      afterFailure,
      opens: Object.fromEntries(runs.opens),
      now: runs.state(),
    }).toStrictEqual({
      afterFailure: { begun: 1, reads: 1, failing: true },
      // Followed anew, and open: current again.
      opens: { a: 2, b: 1 },
      now: { begun: 2, reads: 2, failing: false },
    });
    runs.reading.stop();
  });

  it("follows a run core was out of reach for only with the next read, never beside it", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const runs = scripted(
      [["a", "b"]],
      { a: [1] },
      () => new CoreTimeoutError(timeoutMs)
    );
    await runs.readTimes(1);
    await runs.failsNext();
    await vi.advanceTimersByTimeAsync(60_000);
    const alone = runs.opens.get("a");
    await runs.changed("b");
    await vi.advanceTimersByTimeAsync(60_000);

    expect({ alone, opens: runs.opens.get("a") }).toStrictEqual({
      alone: 1,
      opens: 2,
    });
    runs.reading.stop();
  });

  it("follows a run anew when its follow dropped and following it again failed for good while the read for the drop was on its way", async () => {
    // The pause before following again after a drop (follow-chat.ts): a
    // follow that ended soon after it began waits a jittered share of a
    // second, pinned here at half of it, on a clock that stands still.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    const runs = scripted([["a"]], { a: [2] });
    await runs.readTimes(1);

    runs.holdReads();
    // Core let go of the follow by itself: the page reads, and follows
    // again after its pause.
    runs.tellers.get("a")?.[Symbol.dispose]();
    await vi.advanceTimersByTimeAsync(499);
    const inPause = runs.opens.get("a");
    await vi.advanceTimersByTimeAsync(1);
    await runs.failsNext();
    const whileReading = runs.state();
    runs.letReadsGo();
    await runs.readTimes(2);

    expect({
      inPause,
      whileReading,
      opens: Object.fromEntries(runs.opens),
      now: runs.state(),
    }).toStrictEqual({
      inPause: 1,
      whileReading: { begun: 2, reads: 1, failing: true },
      // Followed a third time once the read came back: current again.
      opens: { a: 3 },
      now: { begun: 2, reads: 2, failing: false },
    });
    runs.reading.stop();
  });
});
