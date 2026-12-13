import type { BrainContestedFact } from "@grasp-os/shared/brain-memories";
import type { Permission } from "@grasp-os/shared/permissions";
import type { Identity } from "@grasp-os/shared/rpc";
import type {
  WaitingFeed,
  WaitingItem,
  WaitingKind,
} from "@grasp-os/shared/waiting";
import { i18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";

import { readRequestNames } from "../activity/pending.tsx";
import type { CoreConnection } from "../core-connection.ts";
import { deadline, unlessAborted } from "../core.ts";
import type { Directory } from "../directory.ts";
import { codeText } from "../error-words.ts";
import { frameChanged } from "../frame/frame-read.ts";
import { loadFromCore } from "../load-from-core.tsx";
import type { Loaded } from "../load-from-core.tsx";
import { readWorkflowTitles, titledDecision } from "../workflows/reads.ts";
import { conflictsWaitingOn } from "./conflicts.ts";
import { readOutcomes } from "./everyones-outcomes.ts";
import type { Outcomes } from "./everyones-outcomes.ts";
import { markShownRead } from "./notifications-page.ts";
import { decidesRequests } from "./waiting.ts";
import type { Viewer } from "./waiting.ts";

// What Home reads (home/home-page.tsx) and what the sidebar counts of it
// (sidebar-inbox.tsx): core's feed of what waits on the person, in one
// read, as someone of their role is shown it. Home reads more beside it:
// the names permission requests are shown with, the workflows its items
// name by the titles the reader may read, and, for an admin, everyone's
// calls of unknown outcome. What happened is Settings' audit trail.

/** The kinds only the organization's admins decide. */
const adminKinds: ReadonlySet<WaitingKind> = new Set([
  "permissionRequest",
  "bindingApproval",
  "skillShare",
]);

/**
 * The feed as someone of the viewer's role is shown it: what an admin
 * decides left out for anyone else, though the connection may have heard
 * an older role than the frame shows.
 */
export const feedFor = (feed: WaitingFeed, viewer: Viewer): WaitingFeed =>
  decidesRequests(viewer)
    ? feed
    : {
        ...feed,
        items: feed.items.filter(({ kind }) => !adminKinds.has(kind)),
      };

/** Core's feed of what waits on the person, as their role shows it, marking nothing read. */
export const readWaitingFeed = async (
  core: Pick<CoreConnection, "withSession">,
  viewer: Viewer
): Promise<Loaded<WaitingFeed>> => {
  const feed = await loadFromCore(
    core,
    async (session) => await session.waiting.list()
  );
  return feed.state === "ready"
    ? { state: "ready", data: feedFor(feed.data, viewer) }
    : feed;
};

/**
 * What Home says of a part core couldn't read: the page's words for
 * core's code, or, for a failure nobody planned for (core sends no
 * reference for a part), that some items may be missing.
 */
const unreadText = (code: string): string => {
  const said = code === "internal.unexpected" ? "" : codeText(code, "");
  return said === ""
    ? i18n._(
        msg`Part of Home couldn't be loaded, so some items may be missing. Reload the page to try again.`
      )
    : said;
};

/** What Home read: the feed, and what it shows the feed's items with. */
export interface WaitingRead {
  /** As its role shows it, workflows by the titles the reader may read. */
  feed: WaitingFeed;
  /** Who and what permission requests name; empty where none waits, or it couldn't be read. */
  directory: Directory;
  /** What couldn't be read, each with why: Home says so rather than look emptier. */
  notRead: Loaded<unknown>[];
  /** Everyone's open calls of unknown outcome but the person's own: an admin's, read on Home only. */
  everyonesOutcomes?: Outcomes;
  /** Facts sources disagree on that nobody settled, which are the person's to settle (`conflicts.ts`). */
  conflicts?: BrainContestedFact[];
  /** The entity that is the person themselves, which a conflict about them names as "You". */
  ownEntity?: string | null;
}

/**
 * The facts sources disagree on that are the person's to settle: every one they may read, their
 * own store's first, as the Brain keeps them apart from the feed; and, where one of
 * theirs alone may be about them, who they themselves are, named "You" there as the Memories page
 * does.
 */
const readConflicts = async (
  core: Pick<CoreConnection, "withSession">,
  identity: Identity,
  left?: AbortSignal
): Promise<{
  conflicts: Loaded<BrainContestedFact[]>;
  ownEntity?: string | null;
}> => {
  const conflicts = await conflictsWaitingOn(
    async (next) =>
      await loadFromCore(
        core,
        async (session) => await session.brainMemories.contested(next),
        left
      ),
    identity
  );
  const own =
    conflicts.state === "ready" &&
    conflicts.data.some(({ about }) => about.entity.store === "own")
      ? await loadFromCore(
          core,
          async (session) => await session.brainMemories.ownEntity(),
          left
        )
      : undefined;
  return {
    conflicts,
    ...(own?.state === "ready" ? { ownEntity: own.data } : {}),
  };
};

/** No names: what a permission request falls back on. */
const noDirectory = (): Directory => ({
  people: new Map(),
  teams: new Map(),
  apps: new Map(),
});

/** The item with the workflows it names by the titles the reader may read. */
const titled = (
  item: WaitingItem,
  titles: ReadonlyMap<string, string>
): WaitingItem => {
  if (item.kind === "heldStart") {
    const { start } = item;
    return {
      ...item,
      start: {
        ...start,
        workflowName: titles.get(start.workflow) ?? start.workflowName,
      },
    };
  }
  if (item.kind === "decision") {
    return { ...item, decision: titledDecision(item.decision, titles) };
  }
  if (item.kind !== "permissionRequest") {
    return item;
  }
  const { request } = item;
  const named: Permission =
    request.workflowNames === undefined
      ? request
      : {
          ...request,
          workflowNames: Object.fromEntries(
            Object.entries(request.workflowNames).map(([id, name]) => [
              id,
              titles.get(id) ?? name,
            ])
          ),
        };
  return { ...item, request: named };
};

/**
 * Marks read the notifications the feed lists, as Home shows them; one
 * that couldn't be stays unread, and shows all the same. Within a few
 * seconds all told, as a read is: the page never waits on it longer.
 */
export const markListedRead = async (
  core: Pick<CoreConnection, "withSession">,
  feed: WaitingFeed,
  onMarked?: () => void
): Promise<void> => {
  const listed = feed.items.flatMap((item) =>
    "notification" in item &&
    !item.notification.read &&
    feed.itemStates[item.id] === undefined
      ? [item.notification]
      : []
  );
  if (listed.length === 0) {
    return;
  }
  const signal = deadline();
  try {
    await unlessAborted(
      core.withSession(
        async (session) => {
          await markShownRead(session, listed);
          onMarked?.();
        },
        signal,
        { repeatable: true }
      ),
      signal
    );
  } catch {
    // Unread still: it shows all the same, and is marked when next shown.
  }
};

/**
 * What waits on the person, for Home: core's feed, in one read, which
 * marks the notifications it lists read, with the names its permission
 * requests and workflows are shown with, and, with `everyonesOutcomes`
 * (an admin's), everyone's calls of unknown outcome, listed no further
 * once the page is `left`: core records each such read in the audit
 * trail, so only Home, which shows them, reads them.
 */
export const readWaiting = async (
  core: Pick<CoreConnection, "withSession">,
  identity: Identity,
  { left }: { left?: AbortSignal } = {}
): Promise<Loaded<WaitingRead>> => {
  // Beside the feed, the facts sources disagree on that are the person's to settle.
  const [read, everyones, contested] = await Promise.all([
    readWaitingFeed(core, identity),
    decidesRequests(identity)
      ? readOutcomes(core, identity.userId, left)
      : undefined,
    readConflicts(core, identity, left),
  ]);
  if (read.state !== "ready") {
    return read;
  }
  await markListedRead(core, read.data, frameChanged);
  const { items } = read.data;
  const requests = items.flatMap((item) =>
    item.kind === "permissionRequest" ? [item.request] : []
  );
  const naming = items.some(
    ({ kind }) =>
      kind === "permissionRequest" ||
      kind === "heldStart" ||
      kind === "decision"
  );
  const [names, overview] = await Promise.all([
    requests.length === 0
      ? undefined
      : loadFromCore(
          core,
          async (session) => await readRequestNames(session, requests)
        ),
    naming ? loadFromCore(core, readWorkflowTitles) : undefined,
  ]);
  const titles: ReadonlyMap<string, string> =
    overview?.state === "ready" ? overview.data : new Map();
  const notRead: Loaded<unknown>[] = read.data.unread.map(({ code }) => ({
    state: "refused",
    message: unreadText(code),
  }));
  if (names !== undefined && names.state !== "ready") {
    notRead.push(names);
  }
  if (everyones !== undefined && everyones.state !== "ready") {
    notRead.push(everyones);
  }
  if (contested.conflicts.state !== "ready") {
    notRead.push(contested.conflicts);
  }
  return {
    state: "ready",
    data: {
      feed: {
        ...read.data,
        items: items.map((item) => titled(item, titles)),
      },
      directory:
        names?.state === "ready" ? names.data.directory : noDirectory(),
      notRead,
      ...(everyones?.state === "ready"
        ? { everyonesOutcomes: everyones.data }
        : {}),
      ...(contested.conflicts.state === "ready"
        ? { conflicts: contested.conflicts.data }
        : {}),
      ...(contested.ownEntity === undefined
        ? {}
        : { ownEntity: contested.ownEntity }),
    },
  };
};
