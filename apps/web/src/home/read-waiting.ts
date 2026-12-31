import type { Permission } from "@grasp-os/shared/permissions";
import type {
  WaitingFeed,
  WaitingItem,
  WaitingKind,
} from "@grasp-os/shared/waiting";
import { i18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";

import { readRequestNames } from "../activity/pending.tsx";
import type { CoreConnection } from "../core/core-connection.ts";
import { deadline, unlessAborted } from "../core/core.ts";
import { loadFromCore } from "../core/load-from-core.tsx";
import type { Loaded } from "../core/load-from-core.tsx";
import { decidesRequests } from "../decisions/decides-requests.ts";
import type { Viewer } from "../decisions/decides-requests.ts";
import type { Directory } from "../directory.ts";
import { codeText } from "../errors/error-words.ts";
import { isLocale } from "../i18n.ts";
import { readWorkflowTitles, titledDecision } from "../workflows/reads.ts";
import { markShownRead } from "./notifications-page.ts";

// What Home reads (home/home-page.tsx) and what the sidebar counts of it
// (waiting-feed.tsx): core's feed of what waits on the person, with every
// page of its decisions, as someone of their role is shown it. Home reads
// more beside it: the names permission requests are shown with, and the
// workflows its items name by the titles the reader may read. What happened
// is Settings' audit trail.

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

/**
 * `feed` with every decision that waits: core lists a page of them, and the
 * rest are read a page at a time, each on its own (`loadFromCore`), as what
 * they ask about is too much for one answer. A page that couldn't be read
 * leaves the feed saying so, with those read.
 */
const withAllDecisions = async (
  core: Pick<CoreConnection, "withSession">,
  { nextDecisions, ...feed }: WaitingFeed
): Promise<WaitingFeed> => {
  const older: WaitingItem[] = [];
  const unread = [...feed.unread];
  let next = nextDecisions ?? null;
  while (next !== null) {
    const cursor: string = next;
    // oxlint-disable-next-line no-await-in-loop -- each page names the next
    const page = await loadFromCore(
      core,
      async (session) => await session.waiting.decisions(cursor)
    );
    if (page.state === "ready") {
      older.push(...page.data.items);
      ({ next } = page.data);
    } else {
      unread.push({ part: "decisions", code: "internal.unexpected" });
      next = null;
    }
  }
  // Where core lists the first of them.
  const after = feed.items.findLastIndex(({ kind }) => kind === "decision") + 1;
  return { ...feed, items: feed.items.toSpliced(after, 0, ...older), unread };
};

/** Core's feed of what waits on the person, as their role shows it, marking nothing read. */
export const readWaitingFeed = async (
  core: Pick<CoreConnection, "withSession">,
  viewer: Viewer
): Promise<Loaded<WaitingFeed>> => {
  const { locale } = i18n;
  const feed = await loadFromCore(
    core,
    async (session) =>
      await session.waiting.list(isLocale(locale) ? locale : undefined)
  );
  return feed.state === "ready"
    ? {
        state: "ready",
        data: feedFor(await withAllDecisions(core, feed.data), viewer),
      }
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
}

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
  if (item.kind === "heldWrite" && item.action.subject.type === "workflow") {
    const name =
      titles.get(item.action.subject.workflowId) ?? item.askedBy?.name ?? null;
    return { ...item, askedBy: { kind: "workflow", name } };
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
  feed: WaitingFeed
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
 * requests and workflows are shown with.
 */
export const readWaiting = async (
  core: Pick<CoreConnection, "withSession">,
  viewer: Viewer
): Promise<Loaded<WaitingRead>> => {
  const read = await readWaitingFeed(core, viewer);
  if (read.state !== "ready") {
    return read;
  }
  await markListedRead(core, read.data);
  const { items } = read.data;
  const requests = items.flatMap((item) =>
    item.kind === "permissionRequest" ? [item.request] : []
  );
  const naming = items.some(
    (item) =>
      item.kind === "permissionRequest" ||
      item.kind === "heldStart" ||
      item.kind === "decision" ||
      (item.kind === "heldWrite" && item.action.subject.type === "workflow")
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
    },
  };
};
