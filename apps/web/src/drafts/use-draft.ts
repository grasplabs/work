import type { ChatWork } from "@grasp-os/shared/chat";
import type { Draft, DraftRead, DraftTold } from "@grasp-os/shared/drafts";
import type { Subject } from "@grasp-os/shared/subject";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { follow } from "../chat/follow-chat.ts";
import type { CoreConnection } from "../core/core-connection.ts";
import { loadFromCore } from "../core/load-from-core.tsx";
import type { Loaded } from "../core/load-from-core.tsx";
import { useCore } from "../core/use-core.ts";

// The draft of an App or a workflow, shared by everyone who builds it
// (core's apps/drafts/drafts.ts), as its page reads it: again whenever core
// says it was written, whoever wrote it (`drafts.watch`), whenever the chat
// beside it says its agent wrote (`worked`), and whenever the page changed it
// itself (`reread`). So another builder's writes come into the page at
// once, an App's preview and a workflow's Flow alike. The watch tells the
// revision each write made: that is handed on at once (`revision`), so a
// preview knows a write is on its way without waiting for the draft to be
// read again, and a revision the page has read already reads nothing. A
// telling past what a fresh read finds reads once and is dropped: it
// can't make the page read again and again. A page that hosts an App's
// preview frame (`builds`) is told each build of its preview too, handed
// on as it comes (`built`), which the frame takes without asking core
// for it; any other is told revisions alone. A page that read the draft
// as it loaded (`seed`, the latest its loader read) shows that from its
// first render, and reads it again only as its watch tells of a change
// since; of what it read and what it loaded, the newer shows.

/**
 * Whether the draft has changes only its builders see: files, or an
 * App's definition alone. None while it isn't read yet.
 */
export const hasChanges = (draft: Draft | undefined): boolean =>
  draft !== undefined && (draft.changed.length > 0 || draft.definitionChanged);

/**
 * Follows the draft of `subject` over `core`: `onTold` hears what core
 * tells of each write (`DraftTold`), and the latest as it follows again,
 * and `onDropped` that the follow ended by itself, so what was written
 * while it wasn't followed is read (follow-chat.ts `follow`, which follows
 * again as it says). A refusal (no longer a builder of it) ends it, as the
 * other reads still come. Returns what stops it.
 */
const followDraft = (
  core: CoreConnection,
  subject: Subject,
  builds: boolean,
  onTold: (told: DraftTold) => void,
  onDropped: () => void
): (() => void) =>
  follow(
    core,
    async (session, ended) =>
      await session.drafts.watch(
        subject,
        Object.assign(
          (told: DraftTold) => {
            onTold(told);
          },
          { [Symbol.dispose]: ended }
        ),
        builds ? { builds } : {}
      ),
    () => {
      // Refused or out of reach: the chat's writes and the page's own
      // still read it again.
    },
    { onDropped }
  );

/** Why a read of a draft came back without it. */
export type DraftUnread = Exclude<Loaded<DraftRead>, { state: "ready" }>;

/** Reads one subject's draft, as `draftReader` makes it. */
interface DraftReader {
  /** Reads it now, or once more after the read on its way. */
  read: () => void;
  /** The watch told of a write at `revision`: read, unless it is read already. */
  told: (revision: number) => void;
  stop: () => void;
}

/**
 * Reads `subject`'s draft over `core` into `onRead`, one read at a time:
 * one asked for while another is on its way follows it, once, however
 * many asked. Each telling of a revision newer than the one read reads
 * once, a telling of it again while that read is on its way nothing, and
 * is handed on until a read covers it (`onAhead`); a read never
 * starts by itself. A read that started after every telling so far is the
 * draft as it is: a told revision past it was never this draft's
 * (revisions count per store), so it is dropped, nothing newer coming.
 */
const draftReader = (
  core: CoreConnection,
  subject: Subject,
  onRead: (draft: DraftRead) => void,
  onAhead: (revision?: number) => void,
  /** Why there is no draft yet, each time a read fails before any came; nothing as it is read again. */
  onUnread: (unread?: DraftUnread) => void,
  /** The read the page loaded with, if any: what it has from the start. */
  loaded: DraftRead | undefined
): DraftReader => {
  let stopped = false;
  let reading = false;
  let again = false;
  /** The revision read last; how many tellings came; a told one past it. */
  let have = loaded?.revision ?? -1;
  let tellings = 0;
  let ahead: number | undefined;
  const read = (): void => {
    if (reading) {
      again = true;
      return;
    }
    reading = true;
    again = false;
    if (have < 0) {
      onUnread();
    }
    const toldBefore = tellings;
    void (async () => {
      const found = await loadFromCore(
        core,
        async (session) => await session.drafts.get(subject)
      );
      reading = false;
      if (stopped) {
        return;
      }
      // A read that fails leaves the one before: the next telling reads again.
      if (found.state === "ready") {
        have = found.data.revision;
        onRead(found.data);
        if (ahead !== undefined && (ahead <= have || toldBefore === tellings)) {
          ahead = undefined;
          onAhead();
        }
      } else if (have < 0) {
        onUnread(found);
      }
      // Once more only for what came while it was on its way.
      if (again) {
        read();
      }
    })();
  };
  return {
    read,
    told: (revision) => {
      // Read already, or told again (a write's build after the write)
      // while the read that telling started is on its way.
      if (
        revision <= have ||
        (reading && ahead !== undefined && revision <= ahead)
      ) {
        return;
      }
      tellings += 1;
      if (ahead === undefined || revision > ahead) {
        ahead = revision;
        onAhead(revision);
      }
      read();
    },
    stop: () => {
      stopped = true;
    },
  };
};

/** Whether `held` is of subject `kind` `id`: what the page holds of another is not shown. */
const isOf = (
  held: { kind: string; id: string } | undefined,
  kind: string | undefined,
  id: string | undefined
): boolean => held !== undefined && held.kind === kind && held.id === id;

/** Why the draft of subject `kind` `id` couldn't be read, as the page last heard of one. */
interface Unread {
  kind: string;
  id: string;
  why: DraftUnread;
}

/** What `unread` says of subject `kind` `id`; nothing of another. */
const whyOf = (
  unread: Unread | undefined,
  kind: string | undefined,
  id: string | undefined
): DraftUnread | undefined =>
  isOf(unread, kind, id) ? unread?.why : undefined;

/** Of a read and a loaded one, the newer: the read where they are even. */
const newer = (
  read: DraftRead | undefined,
  loaded: DraftRead | undefined
): DraftRead | undefined =>
  loaded !== undefined &&
  (read === undefined || loaded.revision > read.revision)
    ? loaded
    : read;

/** What a page with no chat beside it passes as what the chat worked on: nothing, ever. */
export const noChatWork: readonly ChatWork[] = [];

/** A revision of one subject's draft. */
interface Revision {
  kind: string;
  id: string;
  revision: number;
}

/**
 * What the page heard of an App's draft, for its preview's frame: the
 * newest revision it knows, and the newest build of its preview core
 * pushed (`DraftTold.preview`), whatever its revision, which the frame
 * orders itself (web's preview-updates.ts).
 */
export interface DraftHeard {
  revision: number;
  built?: DraftTold;
}

/** A build of one App's draft's preview core pushed, with the revision it was told at. */
interface Built {
  kind: string;
  id: string;
  told: Required<DraftTold>;
}

/** The draft heard at `revision`, with its last build told of, if any. */
const heardAt = (revision: number, built: DraftHeard["built"]): DraftHeard => ({
  revision,
  ...(built === undefined ? {} : { built }),
});

/**
 * The subject's draft as read last, the newest revision of it the page
 * knows (`revision`: the watch's, ahead of the read of it), and what it
 * heard of it (`told`): that revision, with the newest build of its
 * preview core pushed to a page that hosts the preview's frame
 * (`builds`); each undefined until the first lands, and for no subject
 * (`undefined`: one the person doesn't build), which reads nothing. While
 * there is no draft as it couldn't be read, `unread` says why, until
 * `reread`, or a telling of the watch, reads it.
 */
export const useDraft = (
  subject: Subject | undefined,
  /** What the chat beside it worked on (`ChatUpdate.worked`): a change reads again. */
  worked: readonly ChatWork[],
  { builds = false, seed }: { builds?: boolean; seed?: DraftRead } = {}
): {
  draft: DraftRead | undefined;
  unread: DraftUnread | undefined;
  revision: number | undefined;
  told: DraftHeard | undefined;
  reread: () => void;
  /** Takes the revision a save of the page's own made, as the watch would tell it: read once, whichever says it first. */
  wrote: (revision: number) => void;
} => {
  const core = useCore();
  const kind = subject?.kind;
  const id = subject?.id;
  const [read, setRead] = useState<DraftRead>();
  const [unread, setUnread] = useState<Unread>();
  const [told, setTold] = useState<Revision>();
  const [built, setBuilt] = useState<Built>();
  const reader = useRef<DraftReader | null>(null);
  // The seed as the page passes it now, for the subject it opens on.
  const seeded = useEffectEvent(() => seed);
  useEffect(() => {
    if (kind === undefined || id === undefined) {
      return () => {
        // Nothing read or followed.
      };
    }
    const fresh = seeded();
    const loaded = isOf(fresh?.subject, kind, id) ? fresh : undefined;
    const reading = draftReader(
      core,
      { kind, id },
      setRead,
      (revision) => {
        setTold(revision === undefined ? undefined : { kind, id, revision });
      },
      (why) => {
        setUnread(why === undefined ? undefined : { kind, id, why });
      },
      loaded
    );
    reader.current = reading;
    // A page that loaded it has it: what changed since, its watch tells.
    if (loaded === undefined) {
      reading.read();
    }
    const stopFollowing = followDraft(
      core,
      { kind, id },
      builds,
      ({ revision, preview }) => {
        reading.told(revision);
        if (preview !== undefined) {
          setBuilt({ kind, id, told: { revision, preview } });
        }
      },
      reading.read
    );
    return () => {
      reading.stop();
      stopFollowing();
      if (reader.current === reading) {
        reader.current = null;
      }
    };
  }, [core, kind, id, builds]);
  const seenWorked = useRef(worked);
  useEffect(() => {
    if (seenWorked.current !== worked) {
      seenWorked.current = worked;
      // A telling the watch lost (core never waits on one) still comes.
      reader.current?.read();
    }
  }, [worked]);
  const draft = newer(
    isOf(read?.subject, kind, id) ? read : undefined,
    isOf(seed?.subject, kind, id) ? seed : undefined
  );
  const heard = isOf(told, kind, id) ? told?.revision : undefined;
  const revision =
    draft === undefined && heard === undefined
      ? undefined
      : Math.max(draft?.revision ?? -1, heard ?? -1);
  const ofSubject = isOf(built, kind, id) ? built?.told : undefined;
  return {
    draft,
    unread: draft === undefined ? whyOf(unread, kind, id) : undefined,
    revision,
    told: revision === undefined ? undefined : heardAt(revision, ofSubject),
    reread: () => {
      reader.current?.read();
    },
    wrote: (made) => {
      reader.current?.told(made);
    },
  };
};
