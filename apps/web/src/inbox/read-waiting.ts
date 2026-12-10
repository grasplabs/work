import type { Permission } from "@grasp-os/shared/permissions";
import type { Identity } from "@grasp-os/shared/rpc";
import type {
  WaitingFeed,
  WaitingItem,
  WaitingKind,
  WaitingPart,
} from "@grasp-os/shared/waiting";
import { i18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";

import { readRequestNames } from "../activity/pending.tsx";
import type { CoreConnection } from "../core-connection.ts";
import { deadline, unlessAborted } from "../core.ts";
import { codeText } from "../error-words.ts";
import { loadFromCore } from "../load-from-core.tsx";
import type { Loaded } from "../load-from-core.tsx";
import { readWorkflowTitles, titledDecision } from "../workflows/reads.ts";
import { isConflictForViewer } from "./conflicts.ts";
import { readOutcomes } from "./everyones-outcomes.ts";
import { markShownRead } from "./notifications-page.ts";
import { decidesRequests } from "./waiting.ts";
import type { Waiting } from "./waiting.ts";

// What the inbox reads: what waits on the person, each part on its own so
// one that fails leaves the rest, with the workflows its items name by
// the titles the reader may read. What happened is Settings' audit trail.

/** The items of the feed of one kind. */
const ofKind = <Kind extends WaitingKind>(
  feed: WaitingFeed,
  kind: Kind
): Extract<WaitingItem, { kind: Kind }>[] =>
  feed.items.filter(
    (item): item is Extract<WaitingItem, { kind: Kind }> => item.kind === kind
  );

/**
 * What the inbox says of a part it couldn't read: the page's words for
 * core's code, or, for a failure nobody planned for (core sends no
 * reference for a part), that some items may be missing.
 */
const unreadText = (code: string): string => {
  const said = code === "internal.unexpected" ? "" : codeText(code, "");
  return said === ""
    ? i18n._(
        msg`Part of your inbox couldn't be loaded, so some items may be missing. Reload the page to try again.`
      )
    : said;
};

/** One part of the feed: what it read of it, or why it couldn't. */
const partOf = <T>(
  feed: Loaded<WaitingFeed>,
  part: WaitingPart,
  read: (feed: WaitingFeed) => T
): Loaded<T> => {
  if (feed.state !== "ready") {
    return feed;
  }
  const failed = feed.data.unread.find((unread) => unread.part === part);
  return failed === undefined
    ? { state: "ready", data: read(feed.data) }
    : { state: "refused", message: unreadText(failed.code) };
};

/**
 * The facts sources disagree on that are the person's to settle: the
 * first page of those they may read, their own store's first, as the
 * Brain keeps them apart from the feed; and, where one of theirs alone
 * may be about them, who they themselves are, named "You" there as the
 * Memories page does.
 */
const readConflicts = async (
  core: Pick<CoreConnection, "withSession">,
  identity: Identity
): Promise<Pick<Waiting, "conflicts" | "ownEntity">> => {
  const conflicts = await loadFromCore(core, async (session) => {
    const { facts } = await session.brainMemories.contested();
    return facts.filter((fact) => isConflictForViewer(fact, identity));
  });
  const own =
    conflicts.state === "ready" &&
    conflicts.data.some(({ about }) => about.entity.store === "own")
      ? await loadFromCore(
          core,
          async (session) => await session.brainMemories.ownEntity()
        )
      : undefined;
  return {
    conflicts,
    ...(own?.state === "ready" ? { ownEntity: own.data } : {}),
  };
};

/**
 * What waits on the person: core's feed of it, in one read, and the names
 * permission requests are shown with. Reading it marks the
 * notifications it lists as read, as the inbox, which shows them, does;
 * the sidebar's Inbox view, which only says what waits, reads them with
 * `markShownRead: false`. Everyone's unknown outcomes are listed only
 * with `everyonesOutcomes` (the inbox's page, which shows them): core
 * records each such read in the audit trail, so the sidebar's read, every
 * few minutes, would fill it.
 */
export const readWaiting = async (
  core: Pick<CoreConnection, "withSession">,
  identity: Identity,
  {
    markShownRead: marking = true,
    everyonesOutcomes: listOutcomes = false,
    left,
  }: {
    markShownRead?: boolean;
    everyonesOutcomes?: boolean;
    /** The page's signal that it was left: everyone's are listed no further. */
    left?: AbortSignal;
  } = {}
): Promise<Waiting> => {
  // Everyone's, read beside the feed: the person's own are in the feed
  // already, for them to answer, so they are left out here. Beside them
  // too, the facts sources disagree on that are the person's to settle.
  const [feed, everyonesOutcomes, conflicts] = await Promise.all([
    loadFromCore(core, async (session) => await session.waiting.list()),
    listOutcomes && decidesRequests(identity)
      ? readOutcomes(core, identity.userId, left)
      : undefined,
    readConflicts(core, identity),
  ]);
  const notifications = partOf(feed, "notifications", (read) => {
    const listed = read.items.flatMap((item) =>
      item.kind === "openQuestion" ||
      item.kind === "stoppedSchedule" ||
      item.kind === "workflowChanged" ||
      item.kind === "packageNotice" ||
      item.kind === "stoppedEvents" ||
      item.kind === "droppedEvents" ||
      item.kind === "appMessage"
        ? [item.notification]
        : []
    );
    const accounts = new Map(
      read.items.flatMap((item) =>
        (item.kind === "stoppedEvents" || item.kind === "droppedEvents") &&
        item.account !== null
          ? [[item.notification.connection, item.account] as const]
          : []
      )
    );
    return {
      page: {
        notifications: listed,
        unread: read.unreadNotifications,
      },
      accounts,
    };
  });
  // Marked read as shown; one that couldn't be stays unread, and shows all
  // the same. A change, not a read, so not one of the page's reads: but
  // the same twice (read is read), so made again when its connection drops.
  if (marking && notifications.state === "ready") {
    // Within a few seconds all told, as a read is: the page never waits
    // on it longer.
    const signal = deadline();
    try {
      await unlessAborted(
        core.withSession(
          async (session) => {
            await markShownRead(session, notifications.data.page.notifications);
          },
          signal,
          { repeatable: true }
        ),
        signal
      );
    } catch {
      // Unread still: it shows all the same, and is marked when next shown.
    }
  }
  const asked = partOf(feed, "requests", (read) =>
    ofKind(read, "permissionRequest").map(({ request }) => request)
  );
  // Only admins decide them: nobody else is shown any.
  let requests: Waiting["requests"];
  if (decidesRequests(identity)) {
    requests =
      asked.state === "ready"
        ? await loadFromCore(
            core,
            async (session) => await readRequestNames(session, asked.data)
          )
        : asked;
  }
  // Workflows by the titles the reader may read, where any item names one.
  const naming =
    feed.state === "ready" &&
    feed.data.items.some(
      ({ kind }) =>
        kind === "permissionRequest" ||
        kind === "heldStart" ||
        kind === "decision"
    );
  const overview = naming
    ? await loadFromCore(core, readWorkflowTitles)
    : undefined;
  const titles: ReadonlyMap<string, string> =
    overview?.state === "ready" ? overview.data : new Map();
  const titled = (request: Permission): Permission =>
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
  return {
    held: partOf(feed, "held", (read) =>
      ofKind(read, "heldWrite").map(({ action }) => action)
    ),
    outcomes: partOf(feed, "outcomes", (read) =>
      ofKind(read, "unknownOutcome").map(({ outcome }) => outcome)
    ),
    notifications,
    reconnect: partOf(feed, "connections", (read) =>
      ofKind(read, "signInAgain")
    ),
    requests:
      requests?.state === "ready"
        ? {
            state: "ready",
            data: {
              ...requests.data,
              requests: requests.data.requests.map(titled),
            },
          }
        : requests,
    heldStarts: partOf(feed, "heldStarts", (read) =>
      ofKind(read, "heldStart").map(({ start }) => ({
        ...start,
        workflowName: titles.get(start.workflow) ?? start.workflowName,
      }))
    ),
    decisions: partOf(feed, "decisions", (read) =>
      ofKind(read, "decision").map(({ decision }) =>
        titledDecision(decision, titles)
      )
    ),
    ...(decidesRequests(identity)
      ? {
          bindings: partOf(feed, "bindings", (read) =>
            ofKind(read, "bindingApproval")
          ),
          skillShares: partOf(feed, "skillShares", (read) =>
            ofKind(read, "skillShare")
          ),
        }
      : {}),
    ...(everyonesOutcomes === undefined ? {} : { everyonesOutcomes }),
    ...conflicts,
  };
};
