import { errorFields, log } from "@grasp-os/shared/log";
import { teammateChatNewsMs, waitingErrors } from "@grasp-os/shared/waiting";
import type { WaitingFeed, WaitingItem } from "@grasp-os/shared/waiting";
import { waitUntil } from "cloudflare:workers";
import { and, eq, isNull, lte, or, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { DrizzleD1Database } from "drizzle-orm/d1";

import { activeMember } from "../auth/membership-sql.ts";
import { homeItemState } from "../db/core/schema.ts";
import { inList } from "../db/d1.ts";
import { insertWhere } from "../db/insert-where.ts";

// What each person set aside of what waits on them (`home_item_state`): an
// item put off until a time, or put away. Which items a person may set
// aside, the feed's calls decide (decisions/waiting-rpc.ts); a mail card stays
// set aside until its conversation goes on, here (`withoutAnswered`) as where
// Home writes its drafts (`setAsideAmong`).

/**
 * Of mail cards `cards`, by item ID and when their latest message came,
 * the IDs of those `userId` marked done and no message came to since, or
 * put off until later than `now`.
 */
export const setAsideAmong = async (
  env: Env,
  userId: string,
  cards: readonly { itemId: string; at: number }[],
  now: Date
): Promise<Set<string>> => {
  if (cards.length === 0) {
    return new Set();
  }
  const cameLast = new Map(cards.map(({ itemId, at }) => [itemId, at]));
  const states = await drizzle(env.DB)
    .select({
      itemId: homeItemState.itemId,
      status: homeItemState.status,
      snoozeUntil: homeItemState.snoozeUntil,
      updatedAt: homeItemState.updatedAt,
    })
    .from(homeItemState)
    .where(
      and(
        eq(homeItemState.userId, userId),
        inList(homeItemState.itemId, [...cameLast.keys()])
      )
    );
  return new Set(
    states
      .filter(({ itemId, status, snoozeUntil, updatedAt }) => {
        const at = cameLast.get(itemId);
        return (
          at !== undefined &&
          // A date still to come says nothing of when it came
          // (`withoutAnswered`).
          (status === "snoozed"
            ? snoozeUntil !== null && snoozeUntil > now
            : at <= updatedAt.getTime() || at > now.getTime())
        );
      })
      .map(({ itemId }) => itemId)
  );
};

/**
 * A snooze whose time ran out, or a dismissed Soul's chat older than Home
 * tells of chats (`teammateChatNewsMs`). Reading a notice and dismissing it
 * are separate choices; notices' dismissals go with their notices.
 */
const stale = (now: number) =>
  or(
    and(
      eq(homeItemState.status, "snoozed"),
      or(
        isNull(homeItemState.snoozeUntil),
        lte(homeItemState.snoozeUntil, new Date(now))
      )
    ),
    and(
      sql`${homeItemState.itemId} LIKE 'teammateChat:%'`,
      lte(homeItemState.updatedAt, new Date(now - teammateChatNewsMs))
    )
  );

/** Deletes `userId`'s rows that no longer count. */
const pruned = (db: DrizzleD1Database, userId: string, now: number) =>
  db
    .delete(homeItemState)
    .where(and(eq(homeItemState.userId, userId), stale(now)));

/** As {@link pruned}, logging a failure rather than throwing it. */
const pruneQuietly = async (
  db: DrizzleD1Database,
  userId: string,
  now: number
): Promise<void> => {
  try {
    await pruned(db, userId, now);
  } catch (error) {
    log.warn("home.item_states_prune_failed", errorFields(error));
  }
};

/** What `userId` set aside, as of `now`, by item ID; prunes what ran out without waiting for it. */
export const itemStatesOf = async (
  env: Env,
  userId: string,
  now: number
): Promise<WaitingFeed["itemStates"]> => {
  const db = drizzle(env.DB);
  const rows = await db
    .select({
      itemId: homeItemState.itemId,
      status: homeItemState.status,
      snoozeUntil: homeItemState.snoozeUntil,
      updatedAt: homeItemState.updatedAt,
    })
    .from(homeItemState)
    .where(eq(homeItemState.userId, userId));
  const states: WaitingFeed["itemStates"] = {};
  let anyStale = false;
  for (const { itemId, status, snoozeUntil, updatedAt } of rows) {
    if (status !== "snoozed") {
      if (
        itemId.startsWith("teammateChat:") &&
        updatedAt.getTime() <= now - teammateChatNewsMs
      ) {
        anyStale = true;
      } else {
        // A sent reply stays off the feed under the same rules as a dismissal.
        states[itemId] = {
          status: "dismissed",
          updatedAt: updatedAt.toISOString(),
        };
      }
    } else if (snoozeUntil === null || snoozeUntil.getTime() <= now) {
      anyStale = true;
    } else {
      states[itemId] = {
        status,
        snoozeUntil: snoozeUntil.toISOString(),
        updatedAt: updatedAt.toISOString(),
      };
    }
  }
  if (anyStale) {
    // After the answer, best effort: the next read or write prunes again
    // what this misses.
    waitUntil(pruneQuietly(db, userId, now));
  }
  return states;
};

/** When the latest came of what `item` tells of; undefined for one that stays what it is. */
const latestOf = (item: WaitingItem): string | undefined => {
  if (item.kind === "routine" || item.kind === "teammateChat") {
    return item.at ?? undefined;
  }
  // Of any mail the card answers, one added to it since too.
  return item.kind === "brief" && item.entry.kind === "reply"
    ? (item.entry.at ?? item.entry.latestAt)
    : undefined;
};

/**
 * `states` without a mail card marked done before its conversation went
 * on, and a routine or a Soul's chat set aside before it answered again:
 * what they were done with was the message before. A mail dated later than `now` says
 * nothing of when it came, and would never stay done.
 */
export const withoutAnswered = (
  states: WaitingFeed["itemStates"],
  items: readonly WaitingItem[],
  now: number
): WaitingFeed["itemStates"] => {
  const reopened = new Set(
    items.flatMap((item) => {
      const state = states[item.id];
      if (
        state === undefined ||
        (state.status === "snoozed" &&
          item.kind !== "routine" &&
          item.kind !== "teammateChat")
      ) {
        return [];
      }
      const latest = Date.parse(latestOf(item) ?? "");
      return latest > Date.parse(state.updatedAt) && latest <= now
        ? [item.id]
        : [];
    })
  );
  return Object.fromEntries(
    Object.entries(states).filter(([id]) => !reopened.has(id))
  );
};

/**
 * Puts `itemId` off until `until`, or away without one, for `userId`
 * alone, in place of what they chose before. `standing` is what else must
 * still hold as it is written. A removal may have completed since the
 * session check: neither leaves a new row behind.
 */
export const setAside = async (
  env: Env,
  userId: string,
  itemId: string,
  { now, until }: { now: number; until?: number },
  standing?: SQL
): Promise<void> => {
  const db = drizzle(env.DB);
  const state = {
    status: until === undefined ? "dismissed" : "snoozed",
    snoozeUntil: until === undefined ? null : new Date(until),
    updatedAt: new Date(now),
  } as const;
  const [, written] = await db.batch([
    pruned(db, userId, now),
    insertWhere(
      db,
      homeItemState,
      { userId, itemId, ...state },
      and(activeMember(env, userId), standing)
    ).onConflictDoUpdate({
      target: [homeItemState.userId, homeItemState.itemId],
      set: state,
    }),
  ]);
  if (written.meta.changes === 0) {
    throw waitingErrors.create("waiting.invalid_item");
  }
};

/** Takes back what `userId` chose for `itemId`: it waits on them again. */
export const takeBack = async (
  env: Env,
  userId: string,
  itemId: string
): Promise<void> => {
  await drizzle(env.DB)
    .delete(homeItemState)
    .where(
      and(eq(homeItemState.userId, userId), eq(homeItemState.itemId, itemId))
    );
};
