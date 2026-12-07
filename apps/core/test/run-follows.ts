/**
 * Workflow runs followed as a page follows them, over the session API
 * (`watchRun`, `watchCandidateRun`): each telling, and a read after it.
 * Nothing here waits on a clock: each waits for what the page is told.
 */
import type { WorkflowRunTold } from "@grasp-os/shared/workflow-resources";

import type { signedInApi } from "./sign-in.ts";

/** A person's session API, as `signedInApi` opens it. */
type Api = Awaited<ReturnType<typeof signedInApi>>["api"];

/**
 * A page's callback for a follow: what it was told, in order; a promise
 * that it was told so many times in all; and one that core let go of it.
 * A page that `holds` takes each telling only once the test lets it go
 * (`take`): core hands it the next one only after that, and checks the
 * person may still read the run as it does.
 */
export const pageOf = ({ holds = false }: { holds?: boolean } = {}) => {
  const told: WorkflowRunTold[] = [];
  const waiting = new Set<{ count: number; resolve: () => void }>();
  const held = new Set<() => void>();
  const gone = Promise.withResolvers<true>();
  // A callback core calls, and waits on: one that holds answers once the
  // test takes the telling, as a page's that is slow to take it would.
  const onTold: ((telling: WorkflowRunTold) => void) & Disposable =
    // oxlint-disable-next-line typescript/no-misused-promises, typescript/strict-void-return -- see above
    Object.assign(
      async (telling: WorkflowRunTold): Promise<void> => {
        told.push(telling);
        for (const waiter of waiting) {
          if (told.length >= waiter.count) {
            waiting.delete(waiter);
            waiter.resolve();
          }
        }
        if (holds) {
          const taken = Promise.withResolvers<true>();
          held.add(() => {
            taken.resolve(true);
          });
          await taken.promise;
        }
      },
      {
        [Symbol.dispose]: () => {
          gone.resolve(true);
        },
      }
    );
  /** Resolves once the page was told `count` times in all. */
  const toldTimes = async (count: number): Promise<void> => {
    if (told.length >= count) {
      return;
    }
    const heard = Promise.withResolvers<true>();
    waiting.add({
      count,
      resolve: () => {
        heard.resolve(true);
      },
    });
    await heard.promise;
  };
  /** Takes the tellings the page holds. */
  const take = (): void => {
    for (const release of held) {
      held.delete(release);
      release();
    }
  };
  return { told, onTold, gone: gone.promise, toldTimes, take };
};

/**
 * Reads `read` each time `page` is told, as a page does, from the telling
 * after the `after` first, until what it read is `done`: that read, the
 * telling it read on still held by a page that holds them.
 */
export const readUntil = async <T>(
  page: ReturnType<typeof pageOf>,
  read: () => Promise<T>,
  done: (value: T) => boolean,
  after = 0
): Promise<T> => {
  for (let count = after + 1; ; count += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one telling, then one read
    await page.toldTimes(count);
    // oxlint-disable-next-line no-await-in-loop -- see above
    const value = await read();
    if (done(value)) {
      return value;
    }
    page.take();
  }
};

/** Whether a run, or a test run, has ended. */
const ended = ({ endedAt }: { endedAt: string | null }): boolean =>
  endedAt !== null;

/**
 * Run `runId` of workflow `id` once it ended, as `api`'s person follows
 * it to its end: how it ended. The follow is let go of after.
 */
export const endedRun = async (api: Api, id: string, runId: string) => {
  const page = pageOf();
  const subscription = await api.workflowResources.watchRun(
    id,
    runId,
    page.onTold
  );
  try {
    return await readUntil(
      page,
      async () => await api.workflowResources.run(id, runId),
      ended
    );
  } finally {
    await subscription.release();
  }
};

/** Test run `runId` of workflow `id` once it ended, as {@link endedRun}. */
export const endedCandidateRun = async (
  api: Api,
  id: string,
  runId: string
) => {
  const page = pageOf();
  const subscription = await api.workflowResources.watchCandidateRun(
    id,
    runId,
    page.onTold
  );
  try {
    return await readUntil(
      page,
      async () => await api.workflowResources.candidateRun(id, runId),
      ended
    );
  } finally {
    await subscription.release();
  }
};
