import { sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import { alias } from "drizzle-orm/sqlite-core";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";

import { sessions, users } from "../db/core/schema.ts";

// A ban is Better Auth's (its admin plugin's `banned`, `banReason` and
// `banExpires` on the user, and when it began, core's own `banned_at`): the admin plugin refuses every new session of someone
// banned, before core's own sign-in runs (auth.ts). Its own ban, `banUser`,
// needs a session of its global admin role, which nobody here holds, and
// on D1 its two writes (the ban, then `deleteUserSessions`) are two
// statements with nothing atomic between them: a ban whose answer is lost
// leaves sessions standing, with no record. So core writes the same
// columns itself, in its caller's one batch, compared and set, beside the
// end of every session of theirs and the event that records it: all three
// land, or none.

/**
 * Why someone is banned (`users.ban_reason`): `removed` by an admin, for
 * good; `directory` by the directory's daily read, while it lists their
 * account turned off, which alone lifts it.
 */
export type BanReason = "removed" | "directory";

/** `users`, as a ban's conditions read it: apart from any caller's. */
const target = alias(users, "ban_target");

/** A user id, or a column or SQL holding one. */
type UserId = string | SQLiteColumn | SQL;

/**
 * The statements that ban for `reason`, at `at`, everyone `whom` (a SELECT
 * of user ids) names: a removal anyone not removed already, the directory
 * anyone not banned at all, so it never makes a removal liftable; and
 * only while `allowed` holds as it runs (an admin's removal: that they
 * still are one). Then every session of theirs ends. `banning` is that
 * condition, of a user id, as SQL: for the statements that keep what the
 * ban takes away, and its event, which go before these in the same batch.
 * `changedAt`, the time taken right before that batch, is their
 * `banChangedAt` (`liftStatement` says why).
 */
export const banStatements = (
  db: DrizzleD1Database,
  reason: BanReason,
  whom: SQL,
  at: Date,
  changedAt: Date,
  allowed: SQL = sql`1`
) => {
  const banning = (
    userId: UserId
  ): SQL => sql`(${allowed} AND ${userId} IN (${whom})
    AND EXISTS (
      SELECT 1 FROM ${users} AS ${target}
      WHERE ${target.id} = ${userId}
        AND (NOT ${target.banned}${reason === "removed" ? sql` OR ${target.banReason} = 'directory'` : sql``})
    ))`;
  return {
    banning,
    statements: [
      db
        .update(users)
        .set({
          banned: true,
          banReason: reason,
          banExpires: null,
          bannedAt: at,
          banChangedAt: changedAt,
          disconnectedAt: null,
          updatedAt: at,
        })
        .where(banning(users.id)),
      // Whom this ban began for: their sessions end with it.
      db.delete(sessions).where(
        sql`${sessions.userId} IN (
          SELECT ${users.id} FROM ${users}
          WHERE ${users.banReason} = ${reason}
            AND ${users.bannedAt} = ${at.getTime()}
            AND ${users.banned}
        )`
      ),
    ] as const,
  };
};

/**
 * The statement that lifts the ban of everyone `whom` (a SELECT of user
 * ids) names, only while it is one for `reason`: the directory lifts its
 * own, never an admin's removal that overtook it. `lifting` is that
 * condition, of a user id, as SQL, for the event that goes before it in
 * the same batch.
 *
 * Both write `changedAt`, the time taken right before their batch (not
 * the `at` of a read whose I/O came first), as `banChangedAt`: what their
 * own connections shared counts only from a listing that began after it
 * (synced-pairs.ts), so it reads again only once every file's readers
 * were read after the lift, whatever was unshared or deleted while their
 * sync waited, whichever run or page of connect's ends a listing begun
 * before. Nothing of a sync changes here, under a run that may hold it: a
 * listing under way goes on, and counts for nothing; a native file sync
 * relists from the next run after it (brain-sync.ts `relistDueOf`); a
 * declared sync's relist is connect's, at its own time of day. On the
 * person, not their sources: a source made after it (a Drive connected
 * meanwhile) is held to it too.
 */
export const liftStatement = (
  db: DrizzleD1Database,
  reason: BanReason,
  whom: SQL,
  at: Date,
  changedAt: Date
) => {
  const lifting = (userId: UserId): SQL => sql`(${userId} IN (${whom})
    AND EXISTS (
      SELECT 1 FROM ${users} AS ${target}
      WHERE ${target.id} = ${userId}
        AND ${target.banned} AND ${target.banReason} = ${reason}
    ))`;
  return {
    lifting,
    statement: db
      .update(users)
      .set({
        banned: false,
        banReason: null,
        banExpires: null,
        bannedAt: null,
        banChangedAt: changedAt,
        updatedAt: at,
      })
      .where(lifting(users.id)),
  };
};
