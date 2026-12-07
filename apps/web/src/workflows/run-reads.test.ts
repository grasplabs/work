import type { WorkflowRunTold } from "@grasp-os/shared/workflow-resources";
import { describe, expect, it } from "vite-plus/test";

import type { CoreConnection } from "../core-connection.ts";
import { followRunReads } from "./run-reads.ts";
import type { RunWatch } from "./run-reads.ts";

// Several runs read as one (a test's items, item-test.tsx): each is
// followed from the first read that finds it going until a read finds it
// ended, on one follow of its own the whole time, the others' left as they
// are. Core's `withSession` is the boundary, faked: each read answers the
// runs still going, and each follow is counted as it opens and as it is
// let go of.

/** What a read finds: the runs still going. */
type Going = readonly string[];

/** Follows several runs, scripted: what each read finds, in turn. */
const scripted = (finds: readonly Going[]) => {
  /** Reads begun, and reads the page took (`onRead`). */
  let begun = 0;
  let reads = 0;
  const readers = new Set<{ count: number; resolve: () => void }>();
  const opens = new Map<string, number>();
  const releases = new Map<string, number>();
  const tellers = new Map<string, (told: WorkflowRunTold) => void>();
  const session = {
    read: async (): Promise<Going> => {
      const found = finds[Math.min(begun, finds.length - 1)] ?? [];
      begun += 1;
      return await Promise.resolve(found);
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
      opens.set(runId, (opens.get(runId) ?? 0) + 1);
      tellers.set(runId, onTold);
      return await Promise.resolve({
        release: async () => {
          releases.set(runId, (releases.get(runId) ?? 0) + 1);
          await Promise.resolve();
        },
        endedBy: async () => await Promise.resolve(null),
        [Symbol.dispose]: () => {
          // Nothing more held.
        },
      });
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
      // Counted as the page takes it: whatever it follows or lets go of
      // for it is done by the time a test hears of it.
      reads += 1;
      for (const reader of readers) {
        if (reads >= reader.count) {
          readers.delete(reader);
          reader.resolve();
        }
      }
    },
    () => {
      // Nothing fails here.
    }
  );
  /** Run `runId` changed: core tells its follow, and the read ends. */
  const changed = async (runId: string): Promise<void> => {
    const count = reads + 1;
    tellers.get(runId)?.({});
    await readTimes(count);
  };
  return { reading, readTimes, changed, opens, releases };
};

describe("several runs read as one", () => {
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
});
