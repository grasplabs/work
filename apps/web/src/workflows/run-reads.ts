import type { WorkflowRunTold } from "@grasp-os/shared/workflow-resources";

import { follow } from "../chat/follow-chat.ts";
import type { CoreConnection } from "../core/core-connection.ts";
import type { Session } from "../core/core.ts";
import { failureText } from "../errors/error-words.ts";

// A run as a page shows it while it goes (its page, its steps, a test's
// items): read now, and again each time core tells the page the run
// changed (`workflowResources.watchRun`, `watchCandidateRun`), which the
// run's own object tells as each change lands, as a draft's page is told
// of each write (use-draft.ts). A telling carries nothing: what the page
// shows, it reads, as its person. One read at a time: tellings that come
// while one is on its way read once more after it. A follow that dropped
// is followed again (follow-chat.ts `follow`), and core tells it once as
// it opens, so what changed meanwhile is read. A read that failed says
// why, and the person reads again with `retry`, as a chat that didn't
// load is tried again (chat-body.tsx).
//
// The one rule it holds: what the page shows is current (the last read
// came back, and every run it names that still goes has a follow open or
// opening), or the page says it isn't (`onFailed`, with Try again). So a
// read that fails says so; a follow that couldn't start says so and is
// let go of, so the next read that came back follows that run anew (and
// says so again if it fails again); nothing that fails reads by itself,
// so a failure never loops.

/** A page's callback for a run's tellings, with how core lets go of it. */
type Told = ((told: WorkflowRunTold) => void) & Disposable;

/** Follows one run over a session, for `onTold`: the hold `follow` keeps. */
export type RunWatch = (
  session: Session,
  onTold: Told
) => ReturnType<Parameters<typeof follow>[1]>;

/** What follows the runs a page reads, and what reads them again. */
export interface RunReads {
  /** Stops it: nothing is read or followed after. */
  stop: () => void;
  /** Reads again now, the runs followed anew, as the person asks after a failure. */
  retry: () => void;
}

/**
 * Reads `read` into `onRead` over `core` now, and again each time one of
 * the runs `watchesOf` names (by ID, for what was read last, or for
 * nothing read yet) says it changed, one read at a time, until a read is
 * `settled` (nothing more of it changes). After each read, a run no
 * longer named is let go of and one newly named followed; the others stay
 * as they are. Once a read is settled every follow is let go of: an ended
 * run's object is never woken for it. A read or a follow that failed says
 * why (`onFailed`); what was read last stays, the next telling reads
 * again, and so does `retry`.
 */
export const followRunReads = <T>(
  core: CoreConnection,
  watchesOf: (value: T | undefined) => ReadonlyMap<string, RunWatch>,
  read: (session: Session) => Promise<T>,
  settled: (value: T) => boolean,
  onRead: (value: T) => void,
  onFailed: (reason: string) => void
): RunReads => {
  /** Stopped, or settled: nothing more is read or followed. */
  let done = false;
  let reading = false;
  let again = false;
  let last: T | undefined;
  /** What stops each run's follow, by its ID. */
  const following = new Map<string, () => void>();
  const unfollow = (): void => {
    for (const stop of following.values()) {
      stop();
    }
    following.clear();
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
        last = found.value;
        onRead(found.value);
        // Stopped as it took the read (its page went).
        if (done) {
          return;
        }
        if (settled(found.value)) {
          done = true;
          unfollow();
          return;
        }
      }
      // oxlint-disable-next-line no-use-before-define -- each starts the other
      followNamed();
      // Once more only for what came while it was on its way.
      if (again) {
        readNow();
      }
    })();
  };
  /** A follow couldn't start: said, unless nothing more is read. */
  const followFailed = (reason: string): void => {
    if (!done) {
      onFailed(reason);
    }
  };
  /** Follows the runs the last read names, and only those. */
  const followNamed = (): void => {
    if (done) {
      return;
    }
    const named = watchesOf(last);
    for (const [runId, stop] of following) {
      if (!named.has(runId)) {
        stop();
        following.delete(runId);
      }
    }
    for (const [runId, watch] of named) {
      if (following.has(runId)) {
        continue;
      }
      const stop = follow(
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
          // Let go of, if it is still this follow: the next read that
          // comes back follows the run anew. Nothing is read for it.
          if (following.get(runId) === stop) {
            stop();
            following.delete(runId);
          }
          followFailed(reason);
        },
        { onDropped: readNow }
      );
      following.set(runId, stop);
    }
  };
  readNow();
  return {
    stop: () => {
      done = true;
      unfollow();
    },
    retry: () => {
      // A follow that couldn't start is followed anew with the read.
      unfollow();
      readNow();
    },
  };
};
