import type { AuditEntry } from "@grasp-os/shared/audit";
import { actorOf, createAuditEvent } from "@grasp-os/shared/audit";
import {
  disconnectPersonalMaxOwners,
  oauthFlowLifetimeMs,
} from "@grasp-os/shared/connect";
import type { CodedError } from "@grasp-os/shared/errors";
import { identifierSchema } from "@grasp-os/shared/ids";
import { errorFields, log } from "@grasp-os/shared/log";
import { memberErrors } from "@grasp-os/shared/members";
import type {
  DirectoryAccount,
  DirectoryPlacement,
  DirectoryRead,
  Erasure,
  ErasurePreview,
  Guest,
  Member,
  MembersApi,
  RemovedPeoplePage,
} from "@grasp-os/shared/members";
import {
  canBuild,
  isAdmin,
  requireAdmin,
  roleErrors,
  roleSchema,
} from "@grasp-os/shared/roles";
import type { Role } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import { and, asc, eq, gt, isNull, or, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { revocationsOf, tellKept } from "./access-revocations.ts";
import type { KeptRevocation } from "./access-revocations.ts";
import { appsOwnedOrSharedNow } from "./app-access.ts";
import {
  auditedBatch,
  outboxedEventWhere,
  outboxedIfChanged,
  storedEvent,
} from "./audit-outbox.ts";
import {
  activeAdminExists,
  activeMember,
  isRemoved,
  memberNotRemoved,
  notRemoved,
  organizationId,
} from "./auth/auth.ts";
import { signInCodeOf } from "./auth/guest-codes.ts";
import { revokeChatPermissions } from "./chat-connections.ts";
import { personOf } from "./connections.ts";
import {
  channelAccounts,
  directoryPeople,
  directoryReads,
  memberRemovals,
  members,
  notifications,
  sessions,
  skillShares,
  teamMembers,
  teamPins,
  users,
  verifications,
} from "./db/core/schema.ts";
import { inList } from "./db/d1.ts";
import { directoryPlacementOf } from "./directory-placement.ts";
import { directoryKinds } from "./directory-ties.ts";
import { guestsOf, inviteGuest } from "./guest-members.ts";
import { identityChanged } from "./identity-changes.ts";
import { teamsWithMembers } from "./organization-teams.ts";
import {
  erasePerson,
  erasurePreview,
  releaseAddress,
  removedPeople,
} from "./person-erasure.ts";
import { CoreRpcTarget } from "./rpc-target.ts";
import { withPerson } from "./session-check.ts";
import type { SessionCheck } from "./session-check.ts";

// Offboarding (threat model ID4): an admin removes someone from the
// organization, or ends their sessions. Sessions are rows Better Auth reads
// on every request, and every `/rpc` call reads the session again
// (`identify`), so deleting them fails the person's next call and closes
// the connection it came over. A removal also records the removal marker,
// which keeps them out of every sign-in after (`ensureMember`), and makes
// whatever still acts for them (App and agent stubs, and so workflow runs,
// decision Q10) fail with `permission.person_inactive`, since each call
// checks the person is still a member.
//
// The organization always keeps an admin of its own: every change of a
// membership or a role is one conditional statement here that also
// requires the admin making it still to be one, and that another member
// stays an admin (Grasp's staff never count as one). Better Auth's member routes are off
// (`routes.ts`), since they read, then write.

/** Logs a refusal, IDs only, and hands back the error to throw. */
const refusal = (by: Identity, error: CodedError): CodedError => {
  log.warn("member.refused", { actor: by.userId, reason: error.code });
  return error;
};

/**
 * The person an admin names, as the client sent it: never the admin
 * themselves, so nobody locks themselves out, and so every removal leaves
 * the admin who made it, keeping the organization from losing its last
 * admin.
 */
const targetOf = (by: Identity, userId: unknown): string => {
  const parsed = identifierSchema.safeParse(userId);
  if (!parsed.success) {
    throw refusal(by, memberErrors.create("member.not_found"));
  }
  if (parsed.data === by.userId) {
    throw refusal(by, memberErrors.create("member.self"));
  }
  return parsed.data;
};

/**
 * The membership of `userId` an admin hasn't removed, read now: whether or
 * not they may act, so an admin can still remove or change someone the
 * directory suspended.
 */
const membershipOf = async (
  env: Env,
  userId: string
): Promise<{ id: string; role: string } | undefined> => {
  const [membership] = await drizzle(env.DB)
    .select({ id: members.id, role: members.role })
    .from(members)
    .where(
      and(
        eq(members.organizationId, organizationId),
        eq(members.userId, userId),
        notRemoved(userId)
      )
    );
  return membership;
};

/**
 * The Apps `userId` has a role in as a member in role `role`, with the
 * teams they are in when the statement runs, as a condition on `apps`
 * (`revocationsOf`): what lowering their role can take away, for those
 * Apps' hosts to tell their open pages (access-revocations.ts). Every
 * App for an admin; a role that isn't ours reaches nothing.
 */
const reachedAs = (userId: string, role: string): SQL | undefined => {
  const known = roleSchema.safeParse(role);
  if (!known.success) {
    return sql`0`;
  }
  return isAdmin(known.data) ? undefined : appsOwnedOrSharedNow(userId);
};

/** Whether going from role `from` to `to` can take a role in an App away. */
const lowers = (from: string, to: Role): boolean =>
  (isAdmin(from) && !isAdmin(to)) || (canBuild(from) && !canBuild(to));

/** That `userId` is an admin of the organization now, as a SQL condition. */
const isActiveAdmin = (env: Pick<Env, "SIGN_IN">, userId: string): SQL =>
  activeMember(env, userId, ["admin"]);

/** Whether `userId` is an admin of the organization now. */
const stillAdmin = async (env: Env, userId: string): Promise<boolean> => {
  const row = await drizzle(env.DB).get<{ admin: number }>(
    sql`SELECT ${isActiveAdmin(env, userId)} AS admin`
  );
  return row.admin === 1;
};

const memberEntry = (
  by: Identity,
  action: "member.removed" | "member.sessions.revoked",
  memberId: string,
  userId: string
): AuditEntry => ({
  actor: actorOf(by),
  action,
  target: { type: "member", id: memberId },
  detail: { userId },
});

/**
 * The organization's members, by name: for its admins (`listMembers`), and
 * Grasp's admin (admin-snapshot.ts). It checks no permission: its callers
 * must have checked who is asking first.
 */
export const membersOf = async (env: Pick<Env, "DB">): Promise<Member[]> => {
  const rows = await drizzle(env.DB)
    .select({
      userId: members.userId,
      name: users.name,
      email: users.email,
      role: members.role,
      joinedAt: members.createdAt,
      suspendedAt: members.suspendedAt,
      // Their account as the directory read holds it now: none for one it
      // no longer holds. One account each (accounts are never linked);
      // ordered all the same, so the answer never depends on the scan.
      directory: sql<Exclude<DirectoryAccount, "unlisted"> | null>`(
        SELECT CASE
          WHEN ${directoryPeople.deleted} THEN 'deleted'
          WHEN ${directoryPeople.enabled} THEN 'enabled'
          ELSE 'disabled'
        END
        FROM ${directoryPeople}
        WHERE ${directoryPeople.userId} = ${members.userId}
          AND ${inList(
            directoryPeople.provider,
            directoryKinds.map(({ provider }) => provider)
          )}
        ORDER BY ${directoryPeople.provider}, ${directoryPeople.tenant},
          ${directoryPeople.accountId}
        LIMIT 1
      )`,
    })
    .from(members)
    .innerJoin(users, eq(users.id, members.userId))
    .where(
      and(
        eq(members.organizationId, organizationId),
        notRemoved(members.userId)
      )
    )
    .orderBy(asc(users.name), asc(users.id));
  return rows.flatMap(
    ({ role, joinedAt, suspendedAt, directory, ...member }) => {
      // A role that isn't ours gives no access, so it isn't listed as one.
      const parsed = roleSchema.safeParse(role);
      return parsed.success
        ? [
            {
              ...member,
              role: parsed.data,
              joinedAt: joinedAt.toISOString(),
              suspension:
                suspendedAt === null
                  ? null
                  : {
                      since: suspendedAt.toISOString(),
                      reason: directory ?? "unlisted",
                    },
            },
          ]
        : [];
    }
  );
};

/** The organization's members, by name. For admins. */
const listMembers = async (env: Env, by: Identity): Promise<Member[]> => {
  requireAdmin(by);
  return await membersOf(env);
};

/** The organization's teams with their members, for admins only. */
const listTeams = async (
  env: Env,
  by: Identity
): ReturnType<MembersApi["teams"]> => {
  requireAdmin(by);
  return await teamsWithMembers(env);
};

/**
 * Where the daily read of each directory stands (directory-people.ts), for
 * admins: what an admin can act on when it fails, or goes without the
 * deleted accounts. Nothing about any person.
 */
const listDirectoryReads = async (
  env: Env,
  by: Identity
): Promise<DirectoryRead[]> => {
  requireAdmin(by);
  const rows = await drizzle(env.DB)
    .select()
    .from(directoryReads)
    .orderBy(asc(directoryReads.provider));
  return rows.map((row) => ({
    provider: row.provider,
    readAt: row.readAt?.toISOString() ?? null,
    people: row.people,
    disabled: row.disabled,
    failure:
      row.failure === null || row.failedAt === null
        ? null
        : { code: row.failure, at: row.failedAt.toISOString() },
    deletedFailure: row.deletedFailure,
  }));
};

/**
 * Records that `userId` is removed and deletes their membership, their team
 * memberships, every session and notification they have, with the audit
 * event, in one
 * batch. The marker goes in only while they are a member and the admin
 * still is one, checked in the same statement, so a removal racing any
 * other change of membership or role (see `setMemberRole`) never leaves
 * the organization without an admin: the admin making it is never the one
 * removed. Everything after it runs only once the marker is there. Before
 * it, under the same condition, a revocation is kept for every App they
 * reached, in the role and through the teams they had then.
 * Returns whether this call removed them, and the revocations it kept.
 */
const recordRemoval = async (
  env: Env,
  by: Identity,
  userId: string,
  memberId: string
): Promise<{ removed: boolean; kept: KeptRevocation[] }> => {
  const db = drizzle(env.DB);
  const removed = sql`NOT ${notRemoved(userId)}`;
  // Whether or not they may act now: a suspended member is removed too.
  // An admin only while another member stays one (`activeAdminExists`,
  // as for a change of role): Grasp's staff are never that admin, so the
  // company always keeps someone of its own who can keep them out.
  const removing = sql`${memberNotRemoved(userId)} AND ${isActiveAdmin(env, by.userId)}
    AND (${activeAdminExists(userId)} OR NOT EXISTS (
      SELECT 1 FROM ${members}
      WHERE ${members.organizationId} = ${organizationId}
        AND ${members.userId} = ${userId}
        AND ${members.role} = 'admin'
    ))`;
  const [keptForAll, keptForSome, inserted] = await auditedBatch(env, db, [
    // First, under the marker's own condition, while their membership and
    // teams are still there to say what they reached, in the role they
    // have as these statements run, so a role changed since it was read
    // before can't narrow it: every App for an admin, as one row however
    // many Apps there are (access-revocations.ts); otherwise the Apps
    // they own or are shared with.
    revocationsOf(
      db,
      undefined,
      [userId],
      sql`${removing} AND ${isActiveAdmin(env, userId)}`
    ),
    revocationsOf(
      db,
      appsOwnedOrSharedNow(userId),
      [userId],
      sql`${removing} AND NOT ${isActiveAdmin(env, userId)}`
    ),
    db
      .insert(memberRemovals)
      .select(
        sql`SELECT ${organizationId}, ${userId}, ${Date.now()}, NULL
          WHERE ${removing}`
      )
      .onConflictDoNothing()
      .returning({ userId: memberRemovals.userId }),
    outboxedIfChanged(db, memberEntry(by, "member.removed", memberId, userId)),
    db.delete(teamMembers).where(and(eq(teamMembers.userId, userId), removed)),
    // What an admin pinned of their teams: no use for someone removed.
    db.delete(teamPins).where(and(eq(teamPins.userId, userId), removed)),
    db
      .delete(members)
      .where(
        and(
          eq(members.organizationId, organizationId),
          eq(members.userId, userId),
          removed
        )
      ),
    db.delete(sessions).where(and(eq(sessions.userId, userId), removed)),
    // A sign-in code a guest still holds (auth/guest-codes.ts): its row
    // names their address.
    db
      .delete(verifications)
      .where(
        and(
          signInCodeOf(
            sql`(SELECT lower(${users.email}) FROM ${users} WHERE ${users.id} = ${userId})`
          ),
          removed
        )
      ),
    // Their chat accounts too: the agent no longer knows them on any platform.
    db
      .delete(channelAccounts)
      .where(and(eq(channelAccounts.userId, userId), removed)),
    db
      .delete(notifications)
      .where(and(eq(notifications.personId, userId), removed)),
    // The asks of theirs that wait: nobody decides a removed person's ask.
    db
      .delete(skillShares)
      .where(
        and(
          eq(skillShares.requestedBy, userId),
          eq(skillShares.status, "pending"),
          removed
        )
      ),
  ]);
  return {
    removed: inserted.length > 0,
    kept: [...keptForAll, ...keptForSome],
  };
};

/**
 * Records that connect completed disconnecting `userIds`, so the clock
 * trigger stops retrying them once a flow can no longer finish
 * (`retryDisconnects`).
 */
const markDisconnected = async (
  env: Env,
  userIds: readonly string[]
): Promise<void> => {
  await drizzle(env.DB)
    .update(memberRemovals)
    .set({ disconnectedAt: new Date() })
    .where(
      and(
        eq(memberRemovals.organizationId, organizationId),
        inList(memberRemovals.userId, userIds),
        isNull(memberRemovals.disconnectedAt)
      )
    );
};

/**
 * Disconnects the personal connections of someone removed, in connect,
 * which revokes each grant at its provider where it can, deletes the
 * tokens and spends their open OAuth flows. Their connections take no
 * calls for them anyway (they are no longer a member); this takes the
 * tokens out of the vault. First, what their chats' agent was granted or
 * asked for in their chats is revoked, audited (chat-connections.ts):
 * none of it holds for them anyway. What fails here, the clock
 * retries (`retryDisconnects`), both parts: they are done only once both
 * are.
 */
const disconnectPersonal = async (
  env: Env,
  by: Identity,
  userId: string
): Promise<number> => {
  try {
    await revokeChatPermissions(
      env,
      { requestedBy: userId },
      { userId: by.userId, actor: actorOf(by) },
      "person_removed"
    );
    const { disconnected } = await env.CONNECT.disconnectPersonal({
      person: await personOf(env, by),
      ownerUserIds: [userId],
    });
    await markDisconnected(env, [userId]);
    return disconnected;
  } catch (error) {
    log.error("member.disconnect_failed", errorFields(error));
    throw memberErrors.create("member.connections_pending");
  }
};

/**
 * Removes `userId` from the organization for good (see `recordRemoval`),
 * then revokes what their chats' agent was granted or asked for there and
 * disconnects their personal connections (`disconnectPersonal`), and
 * empties their chats' preview stores. Removing someone already
 * removed only does the second part again, so a removal whose disconnect
 * failed can also be finished by trying again.
 */
const removeMember = async (
  env: Env,
  by: Identity,
  userId: unknown
): Promise<{ connectionsDisconnected: number }> => {
  requireAdmin(by);
  const target = targetOf(by, userId);
  const membership = await membershipOf(env, target);
  if (membership) {
    const { removed, kept } = await recordRemoval(
      env,
      by,
      target,
      membership.id
    );
    // Someone else's removal of them may have landed first; otherwise they
    // are the company's last admin, or the admin stopped being one since
    // their session was checked.
    if (!(removed || (await isRemoved(env, target)))) {
      if (await stillAdmin(env, by.userId)) {
        throw refusal(by, memberErrors.create("member.last_admin"));
      }
      throw refusal(by, roleErrors.create("role.forbidden"));
    }
    identityChanged(env, [target]);
    await tellKept(env, kept);
  } else if (!(await isRemoved(env, target))) {
    throw refusal(by, memberErrors.create("member.not_found"));
  }
  // What they typed into Apps' previews stays with each App's test data,
  // which its other builders share (app-preview.ts): no preview is theirs
  // alone, and they no longer reach any.
  return {
    connectionsDisconnected: await disconnectPersonal(env, by, target),
  };
};

/**
 * Ends every session of the member `userId`: their next call fails and
 * its connection closes. They stay a member and may sign in again. The
 * sessions go only while the admin still is one, checked in the same
 * statement as the delete.
 */
const revokeMemberSessions = async (
  env: Env,
  by: Identity,
  userId: unknown
): Promise<void> => {
  requireAdmin(by);
  const target = targetOf(by, userId);
  const membership = await membershipOf(env, target);
  if (!membership) {
    throw refusal(by, memberErrors.create("member.not_found"));
  }
  const db = drizzle(env.DB);
  const [ended] = await auditedBatch(env, db, [
    db
      .delete(sessions)
      .where(and(eq(sessions.userId, target), isActiveAdmin(env, by.userId)))
      .returning({ id: sessions.id }),
    outboxedIfChanged(
      db,
      memberEntry(by, "member.sessions.revoked", membership.id, target)
    ),
  ]);
  // Nothing ended: they had no session, or the admin no longer is one.
  if (ended.length === 0) {
    if (!(await stillAdmin(env, by.userId))) {
      throw refusal(by, roleErrors.create("role.forbidden"));
    }
    return;
  }
  identityChanged(env, [target]);
};

/**
 * Lets the directory's read decide whether `userId` is in team `teamId`
 * again (GRA-2056, directory-teams.ts): takes away the pin an admin's hand
 * add or removal put on the pair. The membership stays as it is until the
 * next read. Only while the admin still is one, in the same statement;
 * audited when a pin went.
 */
const releaseTeamPin = async (
  env: Env,
  by: Identity,
  userId: unknown,
  teamId: unknown
): Promise<{ released: boolean }> => {
  requireAdmin(by);
  const person = identifierSchema.safeParse(userId);
  const team = identifierSchema.safeParse(teamId);
  if (!(person.success && team.success)) {
    throw refusal(by, memberErrors.create("member.not_found"));
  }
  const db = drizzle(env.DB);
  const [released] = await auditedBatch(env, db, [
    db
      .delete(teamPins)
      .where(
        and(
          eq(teamPins.userId, person.data),
          eq(teamPins.teamId, team.data),
          isActiveAdmin(env, by.userId)
        )
      )
      .returning({ userId: teamPins.userId }),
    outboxedIfChanged(db, {
      actor: actorOf(by),
      action: "team.member.pin_released",
      target: { type: "team", id: team.data },
      detail: { userId: person.data },
    }),
  ]);
  if (released.length === 0 && !(await stillAdmin(env, by.userId))) {
    throw refusal(by, roleErrors.create("role.forbidden"));
  }
  return { released: released.length > 0 };
};

/**
 * Who the directory leaves for an admin to place, and the hand pins
 * (directory-placement.ts). For admins.
 */
const directoryPlacement = async (
  env: Env,
  by: Identity
): Promise<DirectoryPlacement> => {
  requireAdmin(by);
  return await directoryPlacementOf(env);
};

/**
 * Gives the member `userId` `role`, the admin themselves included. One
 * conditional update: it changes the role only while it still is the one
 * read here, so the event records the role it replaced, while the admin
 * still is one and, unless the new role is admin, while someone other than
 * `userId` is an admin too. Every change of membership or role goes through
 * a statement like it (`recordRemoval`), so however they race, the
 * organization keeps an admin. When another admin changed the role in
 * between, it changes nothing and says so: the admin sees the new role and
 * can try again.
 */
const setMemberRole = async (
  env: Env,
  by: Identity,
  userId: unknown,
  role: unknown
): Promise<void> => {
  requireAdmin(by);
  const target = identifierSchema.safeParse(userId);
  const parsedRole = roleSchema.safeParse(role);
  if (!parsedRole.success) {
    throw refusal(by, memberErrors.create("member.role_invalid"));
  }
  const membership = target.success
    ? await membershipOf(env, target.data)
    : undefined;
  // A guest's membership holds no member role: no role change makes a
  // guest a member (roles.ts `guestRole`).
  if (
    !(
      target.success &&
      membership &&
      roleSchema.safeParse(membership.role).success
    )
  ) {
    throw refusal(by, memberErrors.create("member.not_found"));
  }
  const newRole = parsedRole.data;
  if (membership.role === newRole) {
    return;
  }
  const db = drizzle(env.DB);
  const keepsAnAdmin =
    newRole === "admin" ? sql`1` : activeAdminExists(target.data);
  const event = createAuditEvent(
    {
      actor: actorOf(by),
      action: "member.role.updated",
      target: { type: "member", id: membership.id },
      detail: {
        userId: target.data,
        previousRole: membership.role,
        role: newRole,
      },
    },
    "core"
  );
  // The Apps they reached in the role they had, kept in the change's
  // batch so that a database away after it loses none of them; none when
  // the new role takes nothing away.
  const reached = lowers(membership.role, newRole)
    ? reachedAs(target.data, membership.role)
    : sql`0`;
  const [[changed], , kept] = await auditedBatch(env, db, [
    db
      .update(members)
      .set({ role: newRole })
      .where(
        and(
          eq(members.organizationId, organizationId),
          eq(members.userId, target.data),
          notRemoved(target.data),
          eq(members.role, membership.role),
          isActiveAdmin(env, by.userId),
          keepsAnAdmin
        )
      )
      .returning({ id: members.id }),
    outboxedEventWhere(db, event, sql`changes() > 0`),
    revocationsOf(db, reached, [target.data], storedEvent(event.id)),
  ]);
  if (changed) {
    identityChanged(env, [target.data]);
    await tellKept(env, kept);
    return;
  }
  const now = await membershipOf(env, target.data);
  if (!now) {
    throw refusal(by, memberErrors.create("member.not_found"));
  }
  if (!(await stillAdmin(env, by.userId))) {
    throw refusal(by, roleErrors.create("role.forbidden"));
  }
  if (now.role !== membership.role) {
    throw refusal(by, memberErrors.create("member.role_changed"));
  }
  throw refusal(by, memberErrors.create("member.last_admin"));
};

/** Most `disconnectPersonal` batches the clock has in flight at once. */
const disconnectBatchesAtOnce = 4;

/**
 * Disconnects what is still connected for removed people: everyone whose
 * disconnect hasn't completed yet, however long ago they were removed and
 * however many there are, and everyone removed within the last OAuth flow
 * lifetime, completed or not. A flow the person took back before the
 * removal (taking it needs their session) can still finish into a
 * connection after their disconnect completed; the flow's lifetime bounds
 * that with room to spare. First it revokes what their chats' agent was
 * granted or asked for (as the system), as `disconnectPersonal` does, so
 * a removal whose revoke failed ends revoked too. When nobody is pending,
 * it doesn't call connect at all. The clock calls it.
 */
export const retryDisconnects = async (env: Env): Promise<void> => {
  const pending = await drizzle(env.DB)
    .select({ userId: memberRemovals.userId })
    .from(memberRemovals)
    .where(
      and(
        eq(memberRemovals.organizationId, organizationId),
        or(
          isNull(memberRemovals.disconnectedAt),
          gt(
            memberRemovals.removedAt,
            new Date(Date.now() - oauthFlowLifetimeMs)
          )
        )
      )
    )
    .orderBy(asc(memberRemovals.removedAt), asc(memberRemovals.userId));
  const batches: string[][] = [];
  for (
    let start = 0;
    start < pending.length;
    start += disconnectPersonalMaxOwners
  ) {
    batches.push(
      pending
        .slice(start, start + disconnectPersonalMaxOwners)
        .map(({ userId }) => userId)
    );
  }
  // Each batch on its own, so one that fails doesn't hold up the rest; it
  // is tried again on the next run. A few at a time, from one shared list,
  // so a long backlog doesn't send connect every batch at once.
  const queue = batches.values();
  const disconnectNext = async (): Promise<void> => {
    for (const ownerUserIds of queue) {
      try {
        // Each person's revoke on its own: one that fails leaves that
        // person pending for the next run, and holds up nobody else.
        // oxlint-disable-next-line no-await-in-loop -- one batch at a time per lane
        const revokes = await Promise.allSettled(
          ownerUserIds.map(
            async (requestedBy) =>
              await revokeChatPermissions(
                env,
                { requestedBy },
                { userId: null, actor: { type: "system" } },
                "person_removed"
              )
          )
        );
        const revoked = ownerUserIds.filter((_, index) => {
          const settled = revokes[index];
          if (settled?.status === "rejected") {
            log.error("member.revoke_failed", errorFields(settled.reason));
          }
          return settled?.status === "fulfilled";
        });
        // oxlint-disable-next-line no-await-in-loop -- one batch at a time per lane
        await env.CONNECT.disconnectPersonal({ person: null, ownerUserIds });
        if (revoked.length > 0) {
          // oxlint-disable-next-line no-await-in-loop -- one batch at a time per lane
          await markDisconnected(env, revoked);
        }
      } catch (error) {
        log.error("member.disconnect_failed", errorFields(error));
      }
    }
  };
  await Promise.all(
    Array.from({ length: disconnectBatchesAtOnce }, disconnectNext)
  );
};

/**
 * A signed-in admin's `members`. Every call checks the session first,
 * then the caller's role.
 */
export class MembersRpc extends CoreRpcTarget implements MembersApi {
  readonly #env: Env;
  readonly #check: SessionCheck;

  constructor(env: Env, check: SessionCheck) {
    super();
    this.#env = env;
    this.#check = check;
  }

  async list(): Promise<Member[]> {
    return await withPerson(
      this.#check,
      async (person) => await listMembers(this.#env, person)
    );
  }

  async teams(): ReturnType<MembersApi["teams"]> {
    return await withPerson(
      this.#check,
      async (person) => await listTeams(this.#env, person)
    );
  }

  async directoryReads(): Promise<DirectoryRead[]> {
    return await withPerson(
      this.#check,
      async (person) => await listDirectoryReads(this.#env, person)
    );
  }

  async remove(userId: string): Promise<{ connectionsDisconnected: number }> {
    return await withPerson(
      this.#check,
      async (person) => await removeMember(this.#env, person, userId)
    );
  }

  async revokeSessions(userId: string): Promise<void> {
    await withPerson(this.#check, async (person) => {
      await revokeMemberSessions(this.#env, person, userId);
    });
  }

  async setRole(userId: string, role: Role): Promise<void> {
    await withPerson(this.#check, async (person) => {
      await setMemberRole(this.#env, person, userId, role);
    });
  }

  async guests(): Promise<Guest[]> {
    return await withPerson(this.#check, async (person) => {
      requireAdmin(person);
      return await guestsOf(this.#env);
    });
  }

  async inviteGuest(email: string): Promise<{ userId: string }> {
    return await withPerson(
      this.#check,
      async (person) => await inviteGuest(this.#env, person, email)
    );
  }

  async erasure(userId: string): Promise<ErasurePreview> {
    return await withPerson(
      this.#check,
      async (person) => await erasurePreview(this.#env, person, userId)
    );
  }

  async releaseAddress(email: string): Promise<{ released: boolean }> {
    return await withPerson(
      this.#check,
      async (person) => await releaseAddress(this.#env, person, email)
    );
  }

  async erase(userId: string, name: string): Promise<Erasure> {
    return await withPerson(
      this.#check,
      async (person) => await erasePerson(this.#env, person, userId, name)
    );
  }

  async releaseTeamPin(
    userId: string,
    teamId: string
  ): Promise<{ released: boolean }> {
    return await withPerson(
      this.#check,
      async (person) => await releaseTeamPin(this.#env, person, userId, teamId)
    );
  }

  async directoryPlacement(): Promise<DirectoryPlacement> {
    return await withPerson(
      this.#check,
      async (person) => await directoryPlacement(this.#env, person)
    );
  }

  async removed(before?: unknown): Promise<RemovedPeoplePage> {
    return await withPerson(
      this.#check,
      async (person) => await removedPeople(this.#env, person, before)
    );
  }
}
