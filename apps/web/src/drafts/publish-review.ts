import { isGeneratedServerFile } from "@grasp-os/runtime/host";
import type { AppReview } from "@grasp-os/shared/app-review";
import type { Draft, DraftProblem } from "@grasp-os/shared/drafts";
import type { ChatSubject } from "@grasp-os/shared/subject";
import { useLingui } from "@lingui/react/macro";
import { useEffect, useRef, useState } from "react";

import { fixQuestion } from "../apps/fix-with-grasp.ts";
import { useGlobalChat } from "../chat/global-chat.tsx";
import type { Session } from "../core.ts";
import { useCore } from "../use-core.ts";
import { publishFailureText, settled } from "./publish-errors.ts";
import { hasChanges } from "./use-draft.ts";

// What Publish reads of a draft before it may go live, for its popover
// (publish-popover.tsx) and for the line of unpublished changes over the
// page (share-with-team.tsx): how the draft's check stands and, for an
// App, all its changes hold.

/**
 * What Publish read of the draft's changes, at the draft's `revision`:
 * whether they pass their checks, what stops them, and, for an App, all
 * they change (`AppsApi.review`).
 */
export interface Review {
  revision: number;
  passed: boolean;
  problems: readonly DraftProblem[];
  /** An App's changes, for its notes; none for a workflow. */
  app: AppReview | null;
}

/**
 * Reads the review of `subject`'s draft: its check, as core checks every
 * kind's (`drafts.check`), and an App's changes from core's review of
 * them, without what Grasp generates (`server/_generated/`), which every
 * save writes again and no one edits.
 */
const readReview = async (
  session: Session,
  subject: ChatSubject
): Promise<Review> => {
  const [check, changes] = await Promise.all([
    session.drafts.check(subject),
    subject.kind === "app" ? session.apps.review(subject.id) : null,
  ]);
  return {
    // The older of the two reads: a write between them refuses the
    // publish (`draft.conflict`), and Publish reads both again.
    revision: Math.min(check.revision, changes?.revision ?? check.revision),
    passed: check.passed,
    problems: check.problems,
    app:
      changes === null
        ? null
        : {
            ...changes,
            files: changes.files.filter(
              ({ path }) => !isGeneratedServerFile(path)
            ),
          },
  };
};

/** What Publish read of the draft's changes, or why it couldn't. */
type ReviewRead =
  | { state: "ready"; review: Review }
  | { state: "failed"; text: string };

/**
 * The draft's changes, read at each write of the draft (`revision`) and
 * each time Publish asks (`again`: Try again after a read that failed,
 * such as a check still building, which drops the read before), while
 * `reading` (someone looks at them, the draft has changes, and Grasp isn't
 * writing it); otherwise the last read stays. A read under way when
 * `reading` ends still lands, so Publish opened after finds it; one
 * asked for before another never replaces it, whichever lands first.
 * Publish never takes it for a later revision than it was read at.
 */
const useReview = (
  subject: ChatSubject,
  revision: number,
  reading: boolean
): { read: ReviewRead | undefined; again: () => void } => {
  const core = useCore();
  const { kind, id } = subject;
  const key = `${kind}:${id}`;
  const [reads, setReads] = useState(0);
  const [read, setRead] = useState<{
    key: string;
    /**
     * Which read it was, counted as they are asked for: no read asked for
     * before it replaces it.
     */
    asked: number;
    revision: number;
    /** None once Try again dropped it, until the read it asked for lands. */
    read?: ReviewRead;
  }>();
  const asks = useRef(0);
  useEffect(() => {
    if (!reading) {
      return;
    }
    asks.current += 1;
    const asked = asks.current;
    const load = async (): Promise<void> => {
      // Not within a page read's few seconds: an App's check builds it.
      const found = await settled(
        core,
        async (session) => await readReview(session, { kind, id })
      );
      const landed: ReviewRead = found.ok
        ? { state: "ready", review: found.value }
        : { state: "failed", text: publishFailureText(found.error) };
      setRead((before) =>
        before?.key === `${kind}:${id}` && before.asked > asked
          ? before
          : { key: `${kind}:${id}`, revision, asked, read: landed }
      );
    };
    void load();
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- `reads` says when to read again
  }, [core, kind, id, revision, reads, reading]);
  return {
    read:
      read?.key === key && read.revision === revision ? read.read : undefined,
    // Publish says it is checking until the new read lands, which is
    // the next asked for: none asked for before it may replace it.
    again: () => {
      setRead({ key, revision, asked: asks.current + 1 });
      setReads((before) => before + 1);
    },
  };
};

/**
 * Whether the check stopped before it could say: it didn't pass, yet it
 * names no problem. Core answers so for an App whose builds couldn't run
 * or didn't finish (`unchecked`, app-gate.ts), keeps no such answer, and
 * builds again at the next check. So there is nothing to fix, only to
 * check again.
 */
export const checkUnfinished = ({ passed, problems }: Review): boolean =>
  !passed && problems.length === 0;

/**
 * The changes to publish, read while someone looks at them (`looking`),
 * it has some and Grasp isn't working on it, with whether they may be
 * published now (`ready`) and Fix with Grasp for what stops them. Their
 * check lints, type-checks and builds the draft on the object that runs
 * its preview, so it is never run for nobody: not as the workspace opens,
 * nor at each write while Publish is closed. Publishing waits for it
 * all the same (`ready`), and core checks and builds the draft again as
 * it publishes it (publish.ts).
 */
export const usePublishable = (
  subject: ChatSubject,
  draft: Draft | undefined,
  running: boolean,
  looking: boolean
) => {
  const { t } = useLingui();
  const chat = useGlobalChat();
  const changing = hasChanges(draft);
  const { read, again } = useReview(
    subject,
    draft?.revision ?? 0,
    looking && changing && !running
  );
  const review = read?.state === "ready" ? read.review : undefined;
  const current = review !== undefined && review.revision === draft?.revision;
  const fix = (problems: readonly DraftProblem[]): void => {
    chat.askAbout(
      subject,
      fixQuestion(
        t`Fix these problems the check found, so it can be published:`,
        problems
      )
    );
  };
  return {
    changing,
    read,
    again,
    /** The changes as read at the draft's revision; none while they're read. */
    review: current ? review : undefined,
    /** Whether the changes may be published now: read, passing, Grasp done. */
    ready: !changing || (current && review.passed && !running),
    fix,
  };
};

export type Publishable = ReturnType<typeof usePublishable>;
