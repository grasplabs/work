import { guestRole } from "@grasp-os/shared/roles";
import { and, eq, or, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { alias } from "drizzle-orm/sqlite-core";

import { keepAuditEvent } from "./audit-outbox.ts";
import { systemAuth } from "./auth/auth.ts";
import { mayAct, organizationId } from "./auth/membership-sql.ts";
import { directoryPeople, members, users } from "./db/core/schema.ts";
import { isLastAdminRefusal } from "./db/d1.ts";
import type { DirectoryKind } from "./directory-ties.ts";

// A member suspended once a complete read of the directory lists their
// account as turned off, and lifted once a later one lists it on again
// (GRA-2056, slice 3a; the threat model is on the issue). A suspension is
// Better Auth's ban for `directory` (auth/grasp-system.ts). It takes
// access away, so every rule fails towards doing nothing:
//
// - Suspended on what: only an account a complete read listed as turned
//   off (`accountEnabled` false, kept by the read as `enabled = 0`), tied
//   to the member by the account's id, as the directory's rows hold it
//   once the read landed. An account missing from the read suspends
//   nobody here. A read that failed writes no rows, so changes nothing.
// - What it takes away: whatever may act or be read as (`mayAct`), and
//   every session they have: their next request fails. What is theirs
//   (teams, pins, the read's marks, connections and their tokens,
//   content) stays exactly as it is, for when it is lifted.
// - The company without an admin: an admin is suspended only while another
//   admin who may act, and whom the directory isn't suspending, remains,
//   so the order people are taken in never matters: when every admin
//   would go, none does, and that is recorded. The database refuses the
//   last one's ban however it races (migration 0319).
// - An admin's own decision undone: the read lifts only its own bans
//   (`directory`), compared and set in the statement that lifts it, so a
//   removal that overtook a suspension stays; and never suspends anyone
//   banned already, so a removal is never made liftable.
// - Run again, or at once with another read: each person's ban or lift
//   is compared and set on its own, from the rows as they are then.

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

/** `members` again, for another admin than the one being suspended. */
const otherAdmin = alias(members, "other_admin");

/** That the read ties `user` to an account of `kind` turned on (`enabled`) or off. */
const tiedTo = (kind: DirectoryKind, user: SQL, enabled: boolean): SQL =>
  sql`EXISTS (
    SELECT 1 FROM ${directoryPeople}
    WHERE ${directoryPeople.provider} = ${kind.provider}
      AND ${directoryPeople.userId} = ${user}
      AND ${directoryPeople.enabled} = ${enabled ? 1 : 0}
  )`;

/** Records `action` of the directory's, on the member `memberId` (`userId`). */
const recorded = async (
  env: Env,
  action: string,
  memberId: string,
  userId: string
): Promise<void> => {
  await keepAuditEvent(env, drizzle(env.DB), {
    actor: { type: "system" },
    action,
    target: { type: "member", id: memberId },
    detail: { userId, via: "directory" },
  });
};

/**
 * Suspends and lifts `kind`'s tied members as the directory's rows say
 * now, after its read landed, one person at a time through `graspSystem`:
 * first each lifting, then each suspension, each recorded as it is made,
 * and each the last-admin rule withholds recorded. Answers whom it
 * suspended, signed out by their ban. Someone listed on again keeps the
 * teams they had: their department places them by the next read.
 */
export const suspendAsListed = async (
  env: Env,
  kind: DirectoryKind
): Promise<string[]> => {
  const db = drizzle(env.DB);
  const user = sql`${members.userId}`;
  const ours = eq(members.organizationId, organizationId);
  // Listed turned on: one account each, since accounts are never linked.
  // Missing from the read lifts nobody.
  const liftable = await db
    .select({ id: members.id, userId: members.userId })
    .from(members)
    .innerJoin(users, eq(users.id, members.userId))
    .where(
      and(
        ours,
        eq(users.banned, true),
        eq(users.banReason, "directory"),
        tiedTo(kind, user, true)
      )
    );
  // Another admin who may act, and whom the directory isn't suspending.
  const anotherAdminStays = sql`EXISTS (
    SELECT 1 FROM ${members} AS ${otherAdmin}
    WHERE ${otherAdmin.organizationId} = ${organizationId}
      AND ${otherAdmin.userId} <> ${members.userId}
      AND ${otherAdmin.role} = 'admin'
      AND ${mayAct(sql`${otherAdmin.userId}`)}
      AND NOT ${tiedTo(kind, sql`${otherAdmin.userId}`, false)}
  )`;
  const disabled = await db
    .select({
      id: members.id,
      userId: members.userId,
      suspendable: sql<number>`${members.role} <> 'admin' OR ${anotherAdminStays}`,
    })
    .from(members)
    .innerJoin(users, eq(users.id, members.userId))
    .where(and(ours, eq(users.banned, false), tiedTo(kind, user, false)));
  if (liftable.length === 0 && disabled.length === 0) {
    return [];
  }
  const auth = await systemAuth(env);
  for (const { id, userId } of liftable) {
    // oxlint-disable-next-line no-await-in-loop -- one person at a time
    const { lifted } = await auth.api.unbanPerson({
      body: { userId, reason: "directory" },
    });
    if (lifted) {
      // oxlint-disable-next-line no-await-in-loop -- one person at a time
      await recorded(env, "member.unsuspended", id, userId);
    }
  }
  const suspended: string[] = [];
  for (const { id, userId, suspendable } of disabled) {
    if (suspendable !== 1) {
      // oxlint-disable-next-line no-await-in-loop -- one person at a time
      await recorded(env, "member.suspension_withheld", id, userId);
      continue;
    }
    try {
      // oxlint-disable-next-line no-await-in-loop -- one person at a time
      const { banned } = await auth.api.banPerson({
        body: { userId, reason: "directory" },
      });
      if (banned) {
        suspended.push(userId);
        // oxlint-disable-next-line no-await-in-loop -- one person at a time
        await recorded(env, "member.suspended", id, userId);
      }
    } catch (error) {
      if (!isLastAdminRefusal(error)) {
        throw error;
      }
      // oxlint-disable-next-line no-await-in-loop -- one person at a time
      await recorded(env, "member.suspension_withheld", id, userId);
    }
  }
  return suspended;
};
