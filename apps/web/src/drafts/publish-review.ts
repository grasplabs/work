import { isGeneratedServerFile } from "@grasp-os/runtime/host";
import type { AppReview } from "@grasp-os/shared/app-review";
import type { Draft, DraftProblem } from "@grasp-os/shared/drafts";
import type { ChatSubject } from "@grasp-os/shared/subject";
import { useLingui } from "@lingui/react/macro";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { publishFixQuestion } from "../apps/fix-with-grasp.ts";
import { useGlobalChat } from "../chat/global-chat.tsx";
import type { Session } from "../core/core.ts";
import { useCore } from "../core/use-core.ts";
import { askCore, publishFailureText } from "./publish-errors.ts";
import type { Unsaved } from "./unsaved-note.tsx";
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
 *
 * Core checks the draft as it is then, which may be past what the page
 * has (`has`, up to `revision`) when its watch lost a write
 * (use-draft.ts): `onBehind` is told, for the page to read its draft
 * again, and once the page has the revision the review was read at, that
 * review holds without another.
 */
const useReview = (
  subject: ChatSubject,
  has: number,
  revision: number,
  reading: boolean,
  onBehind: () => void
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
  /** The draft (`key@revision`) the last review was read at, while the page is behind it. */
  const ahead = useRef<string>(undefined);
  const landed = useEffectEvent((asked: number, of: string, at: number) => {
    if (asked !== asks.current || of !== key) {
      return;
    }
    if (at > revision) {
      ahead.current = `${key}@${at}`;
    }
    if (at > has) {
      onBehind();
    }
  });
  useEffect(() => {
    const caughtUp = ahead.current === `${kind}:${id}@${revision}`;
    if (!reading || caughtUp) {
      ahead.current = undefined;
      return;
    }
    asks.current += 1;
    const asked = asks.current;
    const load = async (): Promise<void> => {
      // Not within a page read's few seconds: an App's check builds it.
      const found = await askCore(
        core,
        async (session) => await readReview(session, { kind, id })
      );
      const next: ReviewRead = found.ok
        ? { state: "ready", review: found.value }
        : { state: "failed", text: publishFailureText(found.error) };
      setRead((before) =>
        before?.key === `${kind}:${id}` && before.asked > asked
          ? before
          : { key: `${kind}:${id}`, revision, asked, read: next }
      );
      if (found.ok) {
        landed(asked, `${kind}:${id}`, found.value.revision);
      }
    };
    void load();
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- `reads` says when to read again
  }, [core, kind, id, revision, reads, reading]);
  const held = read?.key === key ? read : undefined;
  const holds =
    held?.revision === revision ||
    (held?.read?.state === "ready" && held.read.review.revision === revision);
  return {
    read: holds ? held?.read : undefined,
    // Publish says it is checking until the new read lands, which is
    // the next asked for: none asked for before it may replace it.
    again: () => {
      asks.current += 1;
      ahead.current = undefined;
      setRead({ key, revision, asked: asks.current });
      setReads((before) => before + 1);
    },
  };
};

/**
 * Whether the check stopped before it could say: it didn't pass, yet it
 * names no problem. Core answers so for an App whose builds couldn't run
 * or didn't finish (`unchecked`, apps/drafts/gate.ts), keeps no such answer,
 * and builds again at the next check. So there is nothing to fix, only to
 * check again.
 */
const checkUnfinished = ({ passed, problems }: Review): boolean =>
  !passed && problems.length === 0;

/**
 * The draft where the page works on it, apart from the one it publishes: a
 * workflow's canvas reads and saves its own (workflows/use-workflow-draft.ts).
 */
export interface Worked {
  /** The revision it shows, which may be ahead of the shared draft's, or behind it; none while it shows none, and then nothing is published. */
  revision: number | undefined;
  /** It is behind, and couldn't be read again. */
  failed: boolean;
  /** What its builder changed there and it doesn't hold yet. */
  unsaved: Unsaved | undefined;
}

/** Where `draft`, as read last, stands against the one the page works on. */
const standingOf = (draft: Draft | undefined, worked: Worked | undefined) => {
  const has = draft?.revision ?? 0;
  const shows = worked === undefined ? has : worked.revision;
  return {
    has,
    shows,
    // Saved on the page past the draft as read last: that has a change.
    changing:
      hasChanges(draft) || (draft !== undefined && (shows ?? has) > has),
    behind: worked?.failed === true,
    unsaved: worked?.unsaved,
  };
};

/** Whether `found`, if anything, doesn't say how the draft at `has` stands: it stopped short, or is of a later one. */
const endedShort = (found: Review | undefined, has: number): boolean =>
  found !== undefined && (found.revision > has || checkUnfinished(found));

/**
 * The changes to publish, read while someone looks at them (`looking`),
 * it has some and Grasp isn't working on it, with whether they may be
 * published now (`ready`) and Fix with Grasp for what stops them. Their
 * check lints, type-checks and builds the draft on the object that runs
 * its preview, so it is never run for nobody: not as the workspace opens,
 * nor at each write while Publish is closed. Publishing waits for it
 * all the same (`ready`), and core checks and builds the draft again as
 * it publishes it (versions/publish.ts). Where the page works on the draft
 * apart (`worked`), what is published is what shows there: it waits for what
 * isn't saved yet, and until both are at the revision reviewed.
 */
export const usePublishable = (
  subject: ChatSubject,
  draft: Draft | undefined,
  running: boolean,
  looking: boolean,
  /** Reads the page's draft again: its check found a later one. */
  onBehind: () => void,
  worked?: Worked
) => {
  const { i18n } = useLingui();
  const chat = useGlobalChat();
  const { has, shows, changing, behind, unsaved } = standingOf(draft, worked);
  const { read, again } = useReview(
    subject,
    has,
    Math.max(has, shows ?? has),
    looking && changing && !running && unsaved === undefined,
    onBehind
  );
  const found = read?.state === "ready" ? read.review : undefined;
  const agrees = found?.revision === has && shows === has;
  const review = agrees && unsaved === undefined ? found : undefined;
  const fix = (): void => {
    chat.askAbout(subject, publishFixQuestion(i18n));
  };
  return {
    changing,
    read,
    /** Reads what couldn't be: the draft where it is worked on, or the changes. */
    again: behind ? onBehind : again,
    unsaved,
    /** The changes as read at the draft's revision; none while they're read. */
    review,
    /**
     * Whether the check ended without saying how the draft stands: it
     * stopped short, or it is of a later draft than the page has, until the
     * page has read that one, or the page can't show the draft it is of.
     */
    unfinished: unsaved === undefined && (behind || endedShort(found, has)),
    /** Whether the changes may be published now: read, passing, Grasp done. */
    ready:
      unsaved === undefined &&
      (!changing || (review?.passed === true && !running)),
    fix,
  };
};

export type Publishable = ReturnType<typeof usePublishable>;
