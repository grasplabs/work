import type { ListedConnection } from "@grasp-os/shared/connections";
import { isExpectedError } from "@grasp-os/shared/errors";
import { noHomePreferences } from "@grasp-os/shared/home-preferences";
import type { HomeBriefEntry } from "@grasp-os/shared/home-preferences";
import type {
  BriefItem,
  BriefSyncIssue,
  WaitingItem,
} from "@grasp-os/shared/waiting";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import { z } from "zod";

import { statesAtConnect } from "../brain/sync/staff-view.ts";
import { homeFeeds } from "../brain/sync/taken.ts";
import { offeredAmong } from "../connections/offered.ts";
import { connectionOwnersOf } from "../connections/owners.ts";
import { classesOn } from "../connections/tool-classes.ts";
import { brainSyncItems, brainSyncSources } from "../db/core/schema.ts";
import { inList } from "../db/d1.ts";
import { expired } from "../home/brief.ts";
import { suiteOf } from "../home/calls.ts";
import {
  homeChoicesOf,
  ownAmong,
  shownEntry,
  shownPrepared,
} from "../home/choices.ts";
import { withDueFollowUps } from "../home/follow-ups.ts";
import { withStandingDrafts } from "../home/knowledge.ts";
import { keepHomeLanguage } from "../home/refresh.ts";
import { modelSettings } from "../models/models.ts";
import { workspace } from "../platform/durable-objects.ts";
import { personalWorkspaceId } from "../platform/personal-workspace.ts";
import type { PartRead, Reader, WaitingSources } from "./waiting-rpc.ts";

// The Home brief in the feed of what waits on a person (waiting-rpc.ts):
// its items, what the page says of the mail and calendars they come from,
// and which of them another item already stands for.

/** How long ago a personal mail/calendar sync may last have been read to its end before Home flags it stale: a quiet one is read every quarter of an hour. */
export const homeBriefSyncStaleMs = 60 * 60 * 1000;

/** Whether a sync last read at `readAt` has stood still too long by `now`. */
const isLongAgo = (readAt: number, now: number): boolean =>
  now - readAt > homeBriefSyncStaleMs;

/** Where the mail and calendar syncs of one connection stand together. */
interface ConnectionSyncState {
  /** One of them can't be read any more, or what was read can't be kept. */
  failing: boolean;
  /** When each was last read to its end (ms since the epoch), null for never. */
  readAt: (number | null)[];
}

/**
 * Where the mail and calendar syncs of `connectionIds` stand, by connection:
 * connect reads them and says when it last could, and core keeps what it
 * read, and says when that failed (`brain_sync_sources`: `personId`'s own
 * rows alone, never a shared connection's or another person's). When connect
 * doesn't answer, only core's part is known.
 *
 * What fails counts once the last success is long ago, or at once while
 * there was none: it is tried again in a minute, and one hiccup of an
 * Outlook folder is no news. A first read the provider's rate limit holds
 * counts once it was held that long. What core failed to keep counts only
 * where connect's last whole read is long ago too: connect reads no further
 * while a page of its waits for core, and a quiet mailbox gives core nothing
 * new for hours. A folder deleted for good fails until
 * connect next lists the folders, within a day.
 */
const syncStatesOf = async (
  env: Env,
  personId: string,
  connectionIds: readonly string[],
  now: number
): Promise<Map<string, ConnectionSyncState>> => {
  const [read, unkept] = await Promise.all([
    statesAtConnect(env, connectionIds),
    drizzle(env.DB)
      .selectDistinct({ connectionId: brainSyncSources.connectionId })
      .from(brainSyncSources)
      .where(
        and(
          eq(brainSyncSources.personId, personId),
          eq(brainSyncSources.dropped, false),
          inList(brainSyncSources.connectionId, connectionIds),
          inList(brainSyncSources.feed, homeFeeds),
          sql`${brainSyncSources.lastErrorAt} > coalesce(${brainSyncSources.lastSuccessAt}, 0)`,
          sql`coalesce(${brainSyncSources.lastSuccessAt}, 0) < ${now - homeBriefSyncStaleMs}`
        )
      ),
  ]);
  const states = new Map<string, ConnectionSyncState>();
  const stateOf = (connectionId: string): ConnectionSyncState => {
    const state = states.get(connectionId) ?? { failing: false, readAt: [] };
    states.set(connectionId, state);
    return state;
  };
  for (const { connectionId, feed, failedAt, limitedSince, readAt } of read ??
    []) {
    if (homeFeeds.includes(feed)) {
      const state = stateOf(connectionId);
      state.failing ||=
        readAt === null
          ? failedAt !== null ||
            (limitedSince !== null && isLongAgo(limitedSince, now))
          : failedAt !== null && isLongAgo(readAt, now);
      state.readAt.push(readAt);
    }
  }
  for (const { connectionId } of unkept) {
    const state = stateOf(connectionId);
    state.failing ||=
      state.readAt.length === 0 ||
      state.readAt.some((at) => at === null || isLongAgo(at, now));
  }
  return states;
};

/** Whether `connection` is a mailbox and calendar Home reads: Google's or Microsoft's own suite. */
const isMailSuite = ({
  source,
  provider,
}: Pick<ListedConnection, "source" | "provider">): boolean =>
  source === "native" && (provider === "google" || provider === "microsoft");

/**
 * Where a connection with no sync recorded stands: one just connected that
 * Home reads can still have been missed; an app without mail has none.
 */
const unsyncedYet = (
  connection: ListedConnection | undefined
): ConnectionSyncState | undefined =>
  connection !== undefined && isMailSuite(connection)
    ? { failing: false, readAt: [] }
    : undefined;

/** Whether a connection's syncs fail, or one of them hasn't been read since a brief missed what was new in it (`missed`). */
const isFailing = (
  { failing, readAt }: ConnectionSyncState,
  missed: number | undefined
): boolean =>
  failing ||
  (missed !== undefined &&
    (readAt.length === 0 || readAt.some((at) => at === null || at < missed)));

/**
 * Stale or failing mail/calendar syncs among `personId`'s own enabled active
 * connections (`syncStatesOf`), and those whose newest items the last brief
 * couldn't fetch (`unreadAt`), until connect says they were read since.
 */
const syncIssuesOf = async (
  env: Env,
  personId: string,
  enabledIds: readonly string[],
  ownActive: ReadonlyMap<string, ListedConnection>,
  unreadAt: ReadonlyMap<string, number>,
  now: number
): Promise<BriefSyncIssue[]> => {
  if (enabledIds.length === 0) {
    return [];
  }
  const states = await syncStatesOf(env, personId, enabledIds, now);
  const nameCounts = new Map<string, number>();
  for (const connectionId of enabledIds) {
    const connection = ownActive.get(connectionId);
    if (connection !== undefined) {
      nameCounts.set(
        connection.name,
        (nameCounts.get(connection.name) ?? 0) + 1
      );
    }
  }
  const issues: BriefSyncIssue[] = [];
  for (const connectionId of enabledIds) {
    const connection = ownActive.get(connectionId);
    const state = states.get(connectionId) ?? unsyncedYet(connection);
    if (state === undefined || connection === undefined) {
      continue;
    }
    const stale = state.readAt.some((at) => at !== null && isLongAgo(at, now));
    const failing = isFailing(state, unreadAt.get(connectionId));
    if (failing || stale) {
      const lastReadAt = Math.max(0, ...state.readAt.map((at) => at ?? 0));
      const label =
        (nameCounts.get(connection.name) ?? 0) > 1 &&
        connection.accountName !== null &&
        connection.accountName.trim().length > 0
          ? `${connection.name} (${connection.accountName})`
          : connection.name;
      issues.push({
        connectionId,
        name: label,
        status: failing ? "failing" : "stale",
        lastSuccessAt:
          lastReadAt === 0 ? null : new Date(lastReadAt).toISOString(),
      });
    }
  }
  return issues.toSorted(
    (a, b) =>
      a.name.localeCompare(b.name) ||
      a.connectionId.localeCompare(b.connectionId)
  );
};

/**
 * Whether a reply on `entry`, of `mailbox`, can go out from Home
 * (home/send.ts), where the company lets Grasp write to others or not
 * (`allowed`).
 */
const sendingOf = (
  entry: HomeBriefEntry,
  mailbox: ListedConnection | undefined,
  allowed: boolean
): BriefItem["sending"] => {
  const sends =
    entry.kind === "reply" &&
    entry.thread !== "" &&
    mailbox !== undefined &&
    isMailSuite(mailbox);
  if (!sends) {
    return "none";
  }
  return allowed ? "on" : "off";
};

/**
 * The person's own Home brief (meetings today/tomorrow, mail needing a
 * reply), kept only in their own Workspace object. Personal connections
 * only. Company facts are added separately to open meetings at read time.
 */
export const briefPart = async (
  { connections }: Pick<WaitingSources, "connections">,
  { env, person, forMe, language }: Reader
): Promise<PartRead> => {
  const own = workspace(env, personalWorkspaceId(person.userId));
  const readPrefs = async () => {
    try {
      return await own.homePreferences(person.userId);
    } catch (error) {
      if (
        isExpectedError(error) &&
        error.code === "home.preferences_unreadable"
      ) {
        return { preferences: noHomePreferences, version: 0 };
      }
      throw error;
    }
  };
  const [keptBrief, keptPrefs, settings, listed, classes] = await Promise.all([
    own.homeBriefForFeed(person.userId),
    readPrefs(),
    modelSettings(env),
    connections.list(),
    classesOn(env),
    language === undefined
      ? undefined
      : keepHomeLanguage(env, person.userId, language),
  ]);

  // Their own active connections of unhidden entries alone, as in all of
  // Home: not one to sign in to again (`signInAgain`).
  const ownActive = ownAmong(await offeredAmong(env, listed), person.userId);
  const { enabledConnectionIds: enabledIds } = homeChoicesOf(
    keptPrefs,
    ownActive
  );
  const enabledSet = new Set<string>(enabledIds);
  const now = Date.now();
  const entries = await withStandingDrafts(
    env,
    person.userId,
    await withDueFollowUps(
      env,
      person.userId,
      keptBrief.entries.filter(({ entry }) => {
        const connectionId = entry.cites[0]?.connectionId;
        return (
          connectionId !== undefined &&
          enabledSet.has(connectionId) &&
          !expired(entry, now)
        );
      }),
      new Date(now)
    )
  );
  const items: BriefItem[] = entries.map(({ id, entry, prepared, state }) => ({
    kind: "brief",
    id,
    at: entry.at,
    urgent: false,
    waitsOn: forMe,
    verdicts: [],
    entry: entry.kind === "reply" ? shownEntry(entry, enabledSet) : entry,
    prepared: prepared === null ? null : shownPrepared(prepared, enabledSet),
    state,
    sending: sendingOf(
      entry,
      entry.cites[0] && ownActive.get(entry.cites[0].connectionId),
      classes.includes("reach-others")
    ),
  }));
  // A single lookup per active Gmail account, even for a stack of drafts.
  // The client gets presence alone. Missing mailbox settings never hide mail.
  const mailboxes = new Set(
    items.flatMap(({ entry, sending }) => {
      const id = entry.cites[0]?.connectionId;
      return sending === "on" && id && ownActive.get(id)?.provider === "google"
        ? [id]
        : [];
    })
  );
  // The address each reply goes out from, as a send picks it: without it
  // the card names the account.
  const sendsFrom = async () => {
    const ids = new Set(
      items.flatMap(({ entry, sending }) =>
        sending === "none" ? [] : (entry.cites[0]?.connectionId ?? [])
      )
    );
    if (ids.size === 0) {
      return;
    }
    const owners = await connectionOwnersOf(env, [...ids]).catch(() => []);
    const addresses = new Map(
      owners.map((owner) => [owner.id, suiteOf(owner)?.mailbox])
    );
    for (const item of items) {
      const mailbox = addresses.get(item.entry.cites[0]?.connectionId ?? "");
      if (item.sending !== "none" && mailbox !== undefined) {
        item.mailbox = mailbox;
      }
    }
  };
  await Promise.all([
    sendsFrom(),
    ...[...mailboxes].map(async (id) => {
      const signature = await own
        .homeSignature(person.userId, id)
        .catch(() => null);
      if (signature !== null) {
        for (const item of items) {
          if (
            item.sending === "on" &&
            item.entry.cites[0]?.connectionId === id
          ) {
            item.hasSignature = true;
          }
        }
      }
    }),
  ]);
  const syncIssues = await syncIssuesOf(
    env,
    person.userId,
    enabledIds,
    ownActive,
    new Map(
      (keptBrief.brief?.sources ?? []).flatMap(({ connectionId, unreadAt }) =>
        unreadAt === null ? [] : [[connectionId, Date.parse(unreadAt)] as const]
      )
    ),
    now
  );
  return {
    items,
    brief: {
      making: keptBrief.making,
      canMake: settings.models.length > 0,
      muteRuleCount: keptPrefs.preferences.muteRules.length,
      syncIssues,
    },
  };
};

/** Adds `value` to the set keyed by `key` in `map`. */
const addToMapSet = (
  map: Map<string, Set<string>>,
  key: string,
  value: string
) => {
  let set = map.get(key);
  if (set === undefined) {
    set = new Set();
    map.set(key, set);
  }
  set.add(value);
};

/**
 * Looks up synced Brain source keys (`sync:<key>`) in `brain_sync_items` by
 * exact primary key `(connection_id, feed, item_id)` — zero full-connection
 * scans, purely B-tree point lookups.
 */
const lookupSyncKeys = async (
  db: DrizzleD1Database,
  feed: "calendar" | "gmail" | "mail",
  idsByConn: ReadonlyMap<string, ReadonlySet<string>>,
  out: Set<string>
): Promise<void> => {
  if (idsByConn.size === 0) {
    return;
  }
  const connIds = [...idsByConn.keys()];
  const itemIds = [
    ...new Set([...idsByConn.values()].flatMap((set) => [...set])),
  ];
  if (itemIds.length === 0) {
    return;
  }
  const rows = await db
    .select({
      connectionId: brainSyncItems.connectionId,
      itemId: brainSyncItems.itemId,
      key: brainSyncItems.key,
    })
    .from(brainSyncItems)
    .where(
      and(
        inList(brainSyncItems.connectionId, connIds),
        eq(brainSyncItems.feed, feed),
        inList(brainSyncItems.itemId, itemIds)
      )
    )
    .all();
  for (const row of rows) {
    if (idsByConn.get(row.connectionId)?.has(row.itemId) === true) {
      out.add(`sync:${row.key}`);
    }
  }
};

/**
 * Builds exact Outlook mail `item_id` values (`<place>/<message>`) for active
 * mail folders of `personId` from `brain_sync_sources` (using its primary key
 * `(connection_id, feed, place)`), plus any explicit folder named in the held
 * write. Bounded to 100 folder rows.
 */
const outlookMailIdsOf = async (
  db: DrizzleD1Database,
  personId: string,
  messageIdsByConn: ReadonlyMap<string, ReadonlySet<string>>,
  explicitFoldersByConn: ReadonlyMap<string, ReadonlySet<string>>
): Promise<Map<string, Set<string>>> => {
  const out = new Map<string, Set<string>>();
  if (messageIdsByConn.size === 0) {
    return out;
  }
  const connIds = [...messageIdsByConn.keys()];
  const sources = await db
    .select({
      connectionId: brainSyncSources.connectionId,
      place: brainSyncSources.place,
    })
    .from(brainSyncSources)
    .where(
      and(
        eq(brainSyncSources.personId, personId),
        eq(brainSyncSources.dropped, false),
        inList(brainSyncSources.connectionId, connIds),
        eq(brainSyncSources.feed, "mail")
      )
    )
    .limit(100)
    .all();
  const placesByConn = new Map<string, Set<string>>();
  for (const source of sources) {
    addToMapSet(placesByConn, source.connectionId, source.place);
  }
  for (const [connectionId, folders] of explicitFoldersByConn) {
    for (const folder of folders) {
      addToMapSet(placesByConn, connectionId, folder);
    }
  }
  for (const [connectionId, messageIds] of messageIdsByConn) {
    const places = placesByConn.get(connectionId);
    if (places === undefined) {
      continue;
    }
    for (const place of places) {
      for (const messageId of messageIds) {
        addToMapSet(out, connectionId, `${place}/${messageId}`);
      }
    }
  }
  return out;
};

/** Extracts explicit thread, event, and message targets from held writes on brief connections. */
const heldTargetsOf = (
  items: readonly WaitingItem[],
  briefConnections: ReadonlySet<string>
) => {
  const heldBriefKeys = new Set<string>();
  const eventIdsByConn = new Map<string, Set<string>>();
  const messageIdsByConn = new Map<string, Set<string>>();
  const foldersByConn = new Map<string, Set<string>>();
  for (const item of items) {
    if (
      item.kind !== "heldWrite" ||
      !briefConnections.has(item.action.connectionId) ||
      typeof item.action.input !== "string"
    ) {
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(item.action.input);
    } catch {
      continue;
    }
    const parsedInput = z.record(z.string(), z.unknown()).safeParse(parsed);
    if (!parsedInput.success) {
      continue;
    }
    const input = parsedInput.data;
    const { connectionId } = item.action;
    for (const field of ["threadId", "conversationId"]) {
      const value = input[field];
      if (typeof value === "string" && value.length > 0) {
        heldBriefKeys.add(`thread:${connectionId}/${value}`);
      }
    }
    for (const field of ["eventId", "event"]) {
      const value = input[field];
      if (typeof value === "string" && value.length > 0) {
        heldBriefKeys.add(`event:${connectionId}/${value}`);
        addToMapSet(eventIdsByConn, connectionId, value);
      }
    }
    for (const field of ["messageId", "message"]) {
      const value = input[field];
      if (typeof value === "string" && value.length > 0) {
        addToMapSet(messageIdsByConn, connectionId, value);
      }
    }
    for (const field of ["folderId", "folder"]) {
      const value = input[field];
      if (typeof value === "string" && value.length > 0) {
        addToMapSet(foldersByConn, connectionId, value);
      }
    }
  }
  return { heldBriefKeys, eventIdsByConn, messageIdsByConn, foldersByConn };
};

/**
 * Drops any brief item already represented by a `signInAgain` item for the
 * same connection or a `heldWrite` for the same thread or event: the
 * actionable item wins, so the person never sees the same thing twice.
 */
export const dedupBriefItems = async (
  env: Env,
  personId: string,
  items: WaitingItem[]
): Promise<WaitingItem[]> => {
  const briefItems = items.filter(
    (item): item is BriefItem => item.kind === "brief"
  );
  if (briefItems.length === 0) {
    return items;
  }
  const reauthConnections = new Set(
    items.flatMap((item) =>
      item.kind === "signInAgain" ? [item.connection.id] : []
    )
  );
  const briefConnections = new Set<string>(
    briefItems.flatMap((item) =>
      item.entry.cites.map(({ connectionId }) => connectionId)
    )
  );
  const { heldBriefKeys, eventIdsByConn, messageIdsByConn, foldersByConn } =
    heldTargetsOf(items, briefConnections);
  const heldCiteKeys = new Set<string>();
  if (eventIdsByConn.size > 0 || messageIdsByConn.size > 0) {
    const db = drizzle(env.DB);
    const outlookIds = await outlookMailIdsOf(
      db,
      personId,
      messageIdsByConn,
      foldersByConn
    );
    await Promise.all([
      lookupSyncKeys(db, "calendar", eventIdsByConn, heldCiteKeys),
      lookupSyncKeys(db, "gmail", messageIdsByConn, heldCiteKeys),
      lookupSyncKeys(db, "mail", outlookIds, heldCiteKeys),
    ]);
  }
  return items.filter((item) => {
    if (item.kind !== "brief") {
      return true;
    }
    if (
      item.entry.cites.some(({ connectionId }) =>
        reauthConnections.has(connectionId)
      )
    ) {
      return false;
    }
    if (
      heldBriefKeys.has(item.entry.key) ||
      (item.entry.kind === "reply" &&
        heldBriefKeys.has(
          `thread:${item.entry.cites[0]?.connectionId}/${item.entry.thread}`
        ))
    ) {
      return false;
    }
    return !item.entry.cites.some(({ key }) => heldCiteKeys.has(key));
  });
};
