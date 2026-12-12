import { createAuditEvent } from "@grasp-os/shared/audit";
import { guestRole } from "@grasp-os/shared/roles";
import { and, eq, or, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { drizzle } from "drizzle-orm/d1";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import { alias } from "drizzle-orm/sqlite-core";

import { banStatements, liftStatement } from "./auth/bans.ts";
import { mayAct, notBanned, organizationId } from "./auth/membership-sql.ts";
import {
  auditOutbox,
  directoryPeople,
  members,
  users,
} from "./db/core/schema.ts";
import { uuidSql } from "./db/d1.ts";
import { value } from "./db/insert-where.ts";
import type { DirectoryKind } from "./directory-ties.ts";

// A member suspended once a complete read of the directory lists their
// account as turned off, and lifted once a later one lists it on again
// (GRA-2056, slice 3a; the threat model is on the issue). A suspension is
// Better Auth's ban for `directory` (auth/bans.ts). It takes access away,
// so every rule fails towards doing nothing:
//
// - Suspended on what: only an account a complete read listed as turned
//   off (`accountEnabled` false, kept by the read as `enabled = 0`), tied
//   to the member by the account's id. An account missing from the read
//   suspends nobody here. A read that failed, or lost its claim, writes
//   nothing (`holds`).
// - What it takes away: whatever may act or be read as (`mayAct`), and
//   their sessions, in the same batch, with its record: their next request
//   fails. What is theirs (teams, pins, the read's marks, connections and
//   their tokens, content) stays exactly as it is, for when it is lifted.
// - The company without an admin: an admin is suspended only while another
//   admin who may act, and whom this read isn't suspending, remains: decided
//   in the statement from what holds as it runs, so the order of rows never
//   matters. When every admin would go, none does, and that is recorded.
//   The database refuses the last one's ban however it races (migration
//   0322).
// - An admin's own decision undone: the read lifts only its own bans
//   (`directory`), and never bans anyone banned already, so a removal is
//   never made liftable; both compared and set in the statement.
// - A batch that landed though its answer was lost: run again, each
//   statement finds nothing left to do, so nothing is recorded twice.

/**
 * The user IDs of those who hold a membership but may not act now, as
 * `mayAct` has it: members banned, and guests (roles.ts `guestRole`),
 * who are never someone in the company. Whose own connections connect reads
 * nothing of in the background (clock.ts, GRA-2143).
 */
export const pausedUserIds = async (env: Env): Promise<string[]> => {
  const rows = await drizzle(env.DB)
    .select({ userId: members.userId })
    .from(members)
    .innerJoin(users, eq(users.id, members.userId))
    .where(
      and(
        eq(members.organizationId, organizationId),
        or(eq(users.banned, true), eq(members.role, guestRole))
      )
    );
  return rows.map(({ userId }) => userId);
};

/** `members` again, for another admin than the row being written. */
const otherAdmin = alias(members, "other_admin");

/** That the read ties `user` to an account of `kind` turned on (`enabled`) or off. */
const tiedTo = (kind: DirectoryKind, user: SQL, enabled: boolean): SQL =>
  sql`EXISTS (
    SELECT 1 FROM ${directoryPeople}
    WHERE ${directoryPeople.provider} = ${kind.provider}
      AND ${directoryPeople.userId} = ${user}
      AND ${directoryPeople.enabled} = ${enabled ? 1 : 0}
  )`;

/** An audit entry for each row, its ids filled in by SQL. */
const systemEntry = (action: string): string =>
  JSON.stringify(
    createAuditEvent(
      {
        actor: { type: "system" },
        action,
        target: { type: "member", id: "member" },
        detail: { userId: "user", via: "directory" },
      },
      "core"
    )
  );

/**
 * Whom the read that started at `now` suspended (`suspensionStatements`):
 * signed out in its batch.
 */
export const suspendedAt = async (env: Env, now: Date): Promise<string[]> => {
  const rows = await drizzle(env.DB)
    .select({ userId: users.id })
    .from(users)
    .where(
      and(
        eq(users.banReason, "directory"),
        eq(users.bannedAt, now),
        eq(users.banned, true)
      )
    );
  return rows.map(({ userId }) => userId);
};

/**
 * The statements that suspend and lift `kind`'s tied members as the read's
 * rows say, each only while `holds` does (the read's claim), stamped `now`
 * and, as when the ban was set or lifted, `changedAt`, taken right before
 * the batch, after the read's I/O (auth/bans.ts). In order: each lifting recorded, then made; each
 * suspension recorded, then made, and the suspended members' sessions
 * ended; each suspension the last-admin rule withheld recorded. Each is a
 * statement over everyone at once, whatever their number, in the read's
 * one batch. Run after the tie and before the placement. The placement
 * leaves a suspended member's teams as they are, and joins them to none
 * (directory-teams.ts, which places only who may act); a lifting runs
 * first, so who is listed on again is placed in the same batch.
 */
export const suspensionStatements = (
  db: DrizzleD1Database,
  kind: DirectoryKind,
  holds: SQL,
  now: Date,
  changedAt: Date
): BatchItem<"sqlite">[] => {
  const user = sql`${members.userId}`;
  const ours = and(eq(members.organizationId, organizationId), holds);
  /** The members `which` holds of, as a SELECT of their user ids. */
  const membersWhere = (which: SQL): SQL =>
    sql`SELECT ${members.userId} FROM ${members} WHERE ${and(ours, which)}`;
  // Another admin who may act, and whom this read isn't suspending.
  const anotherAdminStays = sql`EXISTS (
    SELECT 1 FROM ${members} AS ${otherAdmin}
    WHERE ${otherAdmin.organizationId} = ${organizationId}
      AND ${otherAdmin.userId} <> ${members.userId}
      AND ${otherAdmin.role} = 'admin'
      AND ${mayAct(sql`${otherAdmin.userId}`)}
      AND NOT ${tiedTo(kind, sql`${otherAdmin.userId}`, false)}
  )`;
  const disabled = tiedTo(kind, user, false);
  const recorded = (action: string, which: SQL) =>
    db.insert(auditOutbox).select(
      db
        .select({
          id: sql<string>`id`.as("id"),
          event:
            sql<string>`json_set(${systemEntry(action)}, '$.id', id, '$.target.id', member_id, '$.detail.userId', user_id)`.as(
              "event"
            ),
          createdAt: value(now.getTime(), "created_at"),
        })
        .from(
          sql`(
          SELECT ${uuidSql} AS id, ${members.id} AS member_id, ${members.userId} AS user_id
          FROM ${members} WHERE ${and(ours, which)}
        )`
        )
    );
  // Listed turned on: one account each, since accounts are never linked.
  // Missing from the read lifts nobody.
  const { lifting, statement: lift } = liftStatement(
    db,
    "directory",
    membersWhere(tiedTo(kind, user, true)),
    now,
    changedAt
  );
  const { banning, statements: suspend } = banStatements(
    db,
    "directory",
    membersWhere(
      sql`${disabled} AND (${members.role} <> 'admin' OR ${anotherAdminStays})`
    ),
    now,
    changedAt
  );
  return [
    recorded("member.unsuspended", lifting(user)),
    lift,
    recorded("member.suspended", banning(user)),
    ...suspend,
    recorded(
      "member.suspension_withheld",
      sql`${disabled} AND ${notBanned(user)}
        AND ${members.role} = 'admin' AND NOT ${anotherAdminStays}`
    ),
  ];
};
