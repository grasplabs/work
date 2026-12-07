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
 * `watches` says its run changed, one read at a time, until a read is
 * `settled` (the run ended: nothing more of it changes). It follows only
 * once a read found it going, or failed, and lets go of every follow as
 * soon as one is settled: an ended run's object is never woken for it. A
 * read or a follow that failed says why (`onFailed`); what was read last
 * stays, and the next telling reads again. Returns what stops it: nothing
 * is read after.
 */
export const followRunReads = <T>(
  core: CoreConnection,
  watches: readonly RunWatch[],
  read: (session: Session) => Promise<T>,
  settled: (value: T) => boolean,
  onRead: (value: T) => void,
  onFailed: (reason: string) => void
): (() => void) => {
  /** Stopped, or settled: nothing more is read or followed. */
  let done = false;
  let reading = false;
  let again = false;
  /** What stops each follow, once they started. */
  let stops: (() => void)[] | undefined;
  const unfollow = (): void => {
    for (const stop of stops ?? []) {
      stop();
    }
    stops = [];
  };
  const readNow = (): void => {
    if (done) {
      return;
    }
    if (reading) {
      again = true;
      return;
    }
    reading = true;
    again = false;
    void (async () => {
      let found: { value: T } | undefined;
      try {
        found = {
          value: await core.withSession(read, undefined, { repeatable: true }),
        };
      } catch (error) {
        if (!done) {
          onFailed(failureText(error));
        }
      }
      reading = false;
      if (done) {
        return;
      }
      if (found !== undefined) {
        onRead(found.value);
        if (settled(found.value)) {
          done = true;
          unfollow();
          return;
        }
      }
      // oxlint-disable-next-line no-use-before-define -- each starts the other
      follows();
      // Once more only for what came while it was on its way.
      if (again) {
        readNow();
      }
    })();
  };
  /** Follows each run, the first time a read found them going. */
  const follows = (): void => {
    if (stops !== undefined) {
      return;
    }
    stops = watches.map((watch) =>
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
          if (!done) {
            onFailed(reason);
          }
        },
        { onDropped: readNow }
      )
    );
  };
  readNow();
  return () => {
    done = true;
    unfollow();
  };
};
