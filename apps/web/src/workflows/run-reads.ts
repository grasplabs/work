import type { WorkflowRunTold } from "@grasp-os/shared/workflow-resources";

import { follow } from "../chat/follow-chat.ts";
import type { CoreConnection } from "../core-connection.ts";
import type { Session } from "../core.ts";
import { failureText } from "../error-words.ts";

// A run as a page shows it while it goes (its page, its steps, a test's
// items): read now, and again each time core tells the page the run
// changed (`workflowResources.watchRun`, `watchCandidateRun`), which the
// run's own object tells as each change lands, as a draft's page is told
// of each write (use-draft.ts). A telling carries nothing: what the page
// shows, it reads, as its person. One read at a time: tellings that come
// while one is on its way read once more after it. A follow that dropped
// is followed again (follow-chat.ts `follow`), and core tells it once as
// it opens, so what changed meanwhile is read.

/** A page's callback for a run's tellings, with how core lets go of it. */
type Told = ((told: WorkflowRunTold) => void) & Disposable;

/** Follows one run over a session, for `onTold`: the hold `follow` keeps. */
export type RunWatch = (
  session: Session,
  onTold: Told
) => ReturnType<Parameters<typeof follow>[1]>;

/**
 * Reads `read` into `onRead` over `core` now, and again each time one of
 * `watches` says its run changed, one read at a time. A read or a follow
 * that failed says why (`onFailed`); what was read last stays, and the
 * next telling reads again. Returns what stops it.
 */
export const followRunReads = <T>(
  core: CoreConnection,
  watches: readonly RunWatch[],
  read: (session: Session) => Promise<T>,
  onRead: (value: T) => void,
  onFailed: (reason: string) => void
): (() => void) => {
  let stopped = false;
  let reading = false;
  let again = false;
  const readNow = (): void => {
    if (reading) {
      again = true;
      return;
    }
    reading = true;
    again = false;
    void (async () => {
      try {
        const value = await core.withSession(read, undefined, {
          repeatable: true,
        });
        if (!stopped) {
          onRead(value);
        }
      } catch (error) {
        if (!stopped) {
          onFailed(failureText(error));
        }
      }
      reading = false;
      // Once more only for what came while it was on its way.
      if (again && !stopped) {
        readNow();
      }
    })();
  };
  readNow();
  const stops = watches.map((watch) =>
    follow(
      core,
      async (session, ended) =>
        await watch(
          session,
          Object.assign(
            () => {
              readNow();
            },
            { [Symbol.dispose]: ended }
          )
        ),
      (reason) => {
        if (!stopped) {
          onFailed(reason);
        }
      },
      { onDropped: readNow }
    )
  );
  return () => {
    stopped = true;
    for (const stop of stops) {
      stop();
    }
  };
};
