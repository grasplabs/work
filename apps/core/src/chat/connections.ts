import { actorOf, delegateActorOf } from "@grasp-os/shared/audit";
import type { AuditActor } from "@grasp-os/shared/audit";
import type { ChatConnectionRequest } from "@grasp-os/shared/chat";
import type { ConnectionPerson } from "@grasp-os/shared/connection-person";
import { connectionOwnersMax } from "@grasp-os/shared/connections";
import type { ConnectionSummary } from "@grasp-os/shared/connections";
import { isExpectedError } from "@grasp-os/shared/errors";
import { permissionIdSchema } from "@grasp-os/shared/ids";
import type { ChatId, ChatRef } from "@grasp-os/shared/ids";
import { errorFields, log } from "@grasp-os/shared/log";
import {
  permissionErrors,
  permissionRequestSchema,
} from "@grasp-os/shared/permissions";
import type { Permission } from "@grasp-os/shared/permissions";
import type { Identity } from "@grasp-os/shared/rpc";
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  ne,
  sql,
} from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import {
  auditedBatch,
  keepAuditEvent,
  outboxedIfChanged,
} from "../audit/outbox.ts";
import { memberOf } from "../auth/identity.ts";
import { activeMember } from "../auth/membership-sql.ts";
import {
  offeredAmong,
  offeredConnections,
  requireOfferedConnection,
} from "../connections/offered.ts";
import { personOf } from "../connections/person.ts";
import { permissions, users } from "../db/core/schema.ts";
import { isUniqueViolation } from "../db/d1.ts";
import { insertWhere } from "../db/insert-where.ts";
import {
  changeEntry,
  findRow,
  noBindingClash,
  revokedWhere,
  requireNoBindingClash,
  tellChat,
  toPermission,
} from "../permissions/permissions.ts";
import {
  callObject,
  chatSession,
  workspace,
} from "../platform/durable-objects.ts";
import { personalWorkspaceId } from "../platform/personal-workspace.ts";
import type { AgentScope } from "./assistant/scope.ts";
import { chatAuthority } from "./assistant/scope.ts";
import type { ChatSignIn } from "./entries.ts";
import { chatRefOf, ofChat } from "./ref.ts";

// Connections a chat's agent asks for, each granted in that chat alone.
// The agent asks (`tools.requestConnection`); the chat's person grants or
// denies a request for their own personal connection (a mailbox, a drive)
// on a card in the chat, and nobody else sees it. A shared connection is
// never asked for: its one audience, which an admin chose, decides who
// uses it in every chat, with no grant (permissions/ungranted-reads.ts,
// GRA-2322). The grant is an ordinary permission of the chat's agent that holds
// only in that chat and only for that person: its `chat_id`, its
// `requested_by` the person the call acts for, and its `workspace_id`
// that person's own, which the call's chat's is (`holdsIn` in
// permissions/permissions.ts), so every call is checked, signed and audited as
// any other, connect still refuses a personal connection to
// anyone but its owner, and every write from chat is still held for the
// person to confirm.
//
// How it can fail, and what stops it:
//
// - Someone grants another person's connection: only the chat's own
//   person decides its requests (the row names them, the chat is theirs
//   in their own Workspace object), and only a request for their own
//   personal connection is ever stored or decided (`personal`, from
//   connect as it was asked for). Connect refuses it to anyone else
//   anyway. An admin never sees, grants or revokes a personal one.
// - A grant that widens a shared connection's audience: none is asked
//   for or stored here, and any grant on one holds only within its
//   audience (permissions/ungranted-reads.ts `requireAudienceOfGrant`).
// - The agent grants itself: its code reaches only its env's stubs; the
//   decision is on `/rpc` alone, behind the person's session.
// - A card replayed or forged: a decision names a request by ID only, and
//   only a waiting request of that very chat and person changes, in one
//   conditional update; anything else is refused as if there were none,
//   and the refusal is audited.
// - A grant that outlives the chat, the person or the connection:
//   deleting the chat, or removing the person, revokes its grants and
//   requests; the grant never holds in another chat or for anyone else;
//   connect refuses a disconnected connection.
// - An admin-hidden connector: it can't be asked for, and a waiting
//   request for it can't be granted, whoever decides.
// - Cross-chat and cross-agent use: the grant holds for the chat's agent
//   in that chat alone, on every check (`authorize`, and every env built).
// - More granted than asked: the decision takes no object, actions or
//   binding: it grants the stored request, exactly as the card showed it.
// - A name taken over: a chat's binding and one that holds everywhere
//   never both go live (`noBindingClash`), whichever is granted later.
// - Asking without end: at most a few requests wait in a chat, and one
//   turned down there can't be asked for again, whatever is asked beside
//   it, nor any part of it by a turn nobody is there for (`turnedDown`),
//   both in the insert itself.
// - An Allow that does more than allow: once the last request is decided,
//   the agent goes on by itself, in one turn (`goOnOnceDecided`), started
//   only by the chat's own person and as one nobody is there for. The turn
//   says nothing of what the agent or anyone else wrote, and each change in
//   it still waits for its own yes.
//
// A card may also sign its person in to an app they haven't connected
// (assistant/connecting.ts), and the chat goes on once they come back from
// there (`goOnConnected`). How that can fail, and what stops it:
//
// - A link, or a page, has a chat go on that nobody connected anything for:
//   nothing the browser sends says so. Only core's callback does, once
//   connect finished a sign-in, and the chat is the page that sign-in was
//   started from, as connect kept it with the flow.
// - Someone else's chat goes on, or one of theirs by another's sign-in:
//   connect finishes a flow only for the person who started it, and the
//   chat is looked up among that person's own.
// - A chat of theirs goes on that asked for something else, or for it long
//   ago: the chat hears of a sign-in, and goes on by it, only where its last
//   turn offered that very app on such a card, and they said nothing since
//   (`AgentConversation.connected`).
// - It goes on twice: connect finishes a flow once, so a callback opened
//   again connects nothing, and core's ID of the sign-in makes one turn.
// - It talks over them: it goes on only where the chat rests, as once they
//   allowed something (`AgentConversation.goesOnWith`), and where it waits
//   for no other answer of theirs: a request still to decide is what it goes
//   on after, by a yes or a no.

/** Most requests one chat may have waiting: no flood of cards. */
export const maxWaitingRequests = 5;

/** Most characters of why the agent asks. */
const reasonMaxLength = 500;

/** What the chat's code sends to ask for a connection. */
const askSchema = z.strictObject({
  connectionId: z.string(),
  resource: z.string().optional(),
  actions: z.array(z.string()),
  binding: z.string(),
  reason: z.string().trim().min(1).max(reasonMaxLength),
});

/** What asking did, as the chat's code reads it. */
export interface AskedConnection {
  /** The request's ID. */
  id: string;
  binding: string;
}

/** A decision on a request, and the audit action it is recorded as. */
type Decision = "granted" | "denied";

const decisionActions = {
  granted: "permission.granted",
  denied: "permission.request_denied",
} as const;

/**
 * The actions of each connection in `offered`, by its ID: a native
 * provider's manifest's (one lookup per provider), a connector's those of
 * its server's list as connect keeps it that the rules class, answered at
 * once and read again for the next ask once stale
 * (`offeredConnectorTools`), so a tool its server just added is offered
 * from the ask after.
 */
const actionsOf = async (
  env: Env,
  offered: readonly ConnectionSummary[]
): Promise<Map<string, string[]>> => {
  const natives = [
    ...new Set(
      offered.flatMap(({ source, provider }) =>
        source === "native" ? [provider] : []
      )
    ),
  ];
  const manifests = new Map(
    await Promise.all(
      natives.map(async (provider) => {
        const tools = await env.CONNECT.catalogTools({
          source: "native",
          id: provider,
        });
        return [provider, tools.map(({ name }) => name)] as const;
      })
    )
  );
  const connectors = offered.flatMap(({ id, source }) =>
    source === "connector" ? [id] : []
  );
  const pages: string[][] = [];
  for (let start = 0; start < connectors.length; start += connectionOwnersMax) {
    pages.push(connectors.slice(start, start + connectionOwnersMax));
  }
  const offers = await Promise.all(
    pages.map(async (page) => await env.CONNECT.offeredConnectorTools(page))
  );
  const listed = new Map(offers.flatMap((page) => Object.entries(page)));
  return new Map(
    offered.map(({ id, source, provider }) => [
      id,
      (source === "native" ? manifests.get(provider) : listed.get(id)) ?? [],
    ])
  );
};

/**
 * The chat's person, as connect needs them (`personOf`, with the email
 * they signed in with read now), or why the agent can't act for them.
 */
const scopePerson = async (
  env: Env,
  scope: Pick<AgentScope, "personId">
): Promise<ConnectionPerson> => {
  const [member, user] = await Promise.all([
    memberOf(env, scope.personId),
    drizzle(env.DB)
      .select({ email: users.email })
      .from(users)
      .where(eq(users.id, scope.personId))
      .get(),
  ]);
  if (member === undefined || user === undefined) {
    throw permissionErrors.create("permission.person_inactive");
  }
  return await personOf(env, { ...member, email: user.email });
};

/**
 * Tells the chat's watchers something waits for its person. A failure is
 * logged: the page reads it at its next change.
 */
const waitingChanged = async (env: Env, scope: AgentScope): Promise<void> => {
  try {
    await callObject(async () => {
      await chatSession(env, scope).heldChanged(scope.personId);
    });
  } catch (error) {
    log.warn("chat.held_push_failed", {
      workspaceId: scope.workspaceId,
      chatId: scope.chatId,
      ...errorFields(error),
    });
  }
};

/**
 * Whether the person's own connection asked for in this chat could be
 * granted: only by them, on a card in the chat, and a chat app's
 * conversation is no chat in Grasp (GRA-1919): asked there, nobody could
 * ever decide it.
 */
export const grantableIn = (scope: Pick<AgentScope, "via">): boolean =>
  scope.via === undefined || scope.via === "web";

/** The connections connect lists for the chat's person, still a member. */
export const listedToChat = async (
  env: Env,
  scope: Pick<AgentScope, "personId">
): Promise<ConnectionSummary[]> =>
  await env.CONNECT.listConnections(await scopePerson(env, scope));

/**
 * The connections a chat's `list()` may name, as connect lists them for
 * its person, of entries an admin hasn't hidden (`offeredAmong`): those
 * active and those that need someone to sign in again. Never an outside
 * API.
 */
const offeredToChat = async (
  env: Env,
  scope: Pick<AgentScope, "personId">
): Promise<ConnectionSummary[]> =>
  await offeredAmong(env, await listedToChat(env, scope), [
    "active",
    "needs_reauth",
  ]);

/** One listing for discovery, including connections waiting for sign-in.
 * Only active ones have actions. The chat still checks audience, grants
 * and tool choices before counting or offering anything to call. */
export const callableConnections = async (
  env: Env,
  scope: Pick<AgentScope, "personId">
) => {
  const offered = await offeredToChat(env, scope);
  const actions = await actionsOf(
    env,
    offered.filter(({ status }) => status === "active")
  );
  return offered.map((summary) => ({
    ...summary,
    actions: actions.get(summary.id) ?? [],
  }));
};

/**
 * The requests of `chat` turned down that stand in the way of `actions`
 * (JSON) on connection `objectId`: in a turn its person asked, one whose
 * every action is among them, so less than they turned down may be asked
 * for; in one nobody is there for (`unattended`), one with any of them.
 */
const turnedDown = (
  chat: ChatRef & Pick<AgentScope, "unattended">,
  objectId: string,
  actions: string
): SQL => {
  const asked = sql`(SELECT value FROM json_each(${actions}))`;
  const each = sql`SELECT 1 FROM json_each(${permissions.actions}) WHERE value`;
  return sql`${ofChat(permissions, chat)} AND ${permissions.status} = 'revoked' AND ${permissions.objectId} = ${objectId}
    AND ${chat.unattended === true ? sql`EXISTS (${each} IN ${asked})` : sql`NOT EXISTS (${each} NOT IN ${asked})`}`;
};

/** Why a request wasn't stored, read once the insert took nothing. */
const whyNotStored = async (
  env: Env,
  {
    chat,
    agentId,
    objectId,
    actions,
    binding,
  }: {
    chat: ChatRef & Pick<AgentScope, "unattended">;
    agentId: string;
    objectId: string;
    actions: string;
    binding: string;
  }
): Promise<Error> => {
  const db = drizzle(env.DB);
  const [deniedBefore, taken] = await Promise.all([
    db
      .select({ id: permissions.id })
      .from(permissions)
      .where(turnedDown(chat, objectId, actions))
      .get(),
    db
      .select({ id: permissions.id })
      .from(permissions)
      .where(
        and(
          eq(permissions.subjectType, "agent"),
          eq(permissions.subjectId, agentId),
          eq(permissions.binding, binding),
          isNull(permissions.chatId),
          ne(permissions.status, "revoked")
        )
      )
      .get(),
  ]);
  if (deniedBefore !== undefined) {
    return permissionErrors.create("permission.denied_before");
  }
  if (taken !== undefined) {
    return permissionErrors.create("permission.conflict", { binding });
  }
  return permissionErrors.create("permission.too_many_requests");
};

/**
 * Asks, for the chat's agent, to use its person's own personal connection
 * in this chat alone: one of `offeredConnections`, with actions it has, under a binding name no
 * permission of the agent here has. It allows nothing until it is
 * granted. Stored in one conditional insert, only while fewer than
 * {@link maxWaitingRequests} wait in the chat, the same connection and
 * actions weren't turned down there, and no permission that holds
 * everywhere has the name. Audited as the agent's, acting for its person;
 * the chat's page shows it at once.
 */
export const askInChat = async (
  env: Env,
  scope: AgentScope,
  input: unknown,
  /** Admits the write, called right before it is committed: throws to refuse it. */
  admit?: () => Promise<void>
): Promise<AskedConnection> => {
  const { reason, ...ask } = permissionErrors.parse(
    "permission.invalid",
    askSchema,
    input
  );
  const authority = chatAuthority(scope);
  const { object, actions, binding } = permissionErrors.parse(
    "permission.invalid",
    permissionRequestSchema,
    {
      subject: authority.subject,
      object: {
        type: "connection",
        connectionId: ask.connectionId,
        ...(ask.resource === undefined ? {} : { resource: ask.resource }),
      },
      actions: ask.actions,
      binding: ask.binding,
    }
  );
  if (object.type !== "connection") {
    throw permissionErrors.create("permission.invalid");
  }
  const offered = await offeredConnections(env, await scopePerson(env, scope));
  const connection = offered.find(({ id }) => id === object.connectionId);
  if (connection?.ownerUserId === null) {
    throw permissionErrors.create("permission.invalid", {
      issues: [
        "connectionId: A shared connection is never asked for: everyone its audience holds uses it in any chat with no request (connectionsList), and one not listed isn't for this chat.",
      ],
    });
  }
  if (connection === undefined) {
    throw permissionErrors.create("permission.invalid", {
      issues: [
        "connectionId: No connection you may ask for has that ID (connectionsAvailable).",
      ],
    });
  }
  // A connector's list as its server answers now, or why it can't.
  const known =
    connection.source === "connector"
      ? Object.keys(await env.CONNECT.connectorToolClasses(connection.id))
      : await actionsOf(env, [connection]).then(
          (all) => all.get(connection.id) ?? []
        );
  const unknown = actions.filter((action) => !known.includes(action));
  if (unknown.length > 0) {
    throw permissionErrors.create("permission.invalid", {
      issues: unknown.map((action) => `actions: It has no action ${action}.`),
    });
  }
  if (!grantableIn(scope)) {
    throw permissionErrors.create("permission.own_in_chat_app");
  }
  const row: typeof permissions.$inferSelect = {
    id: crypto.randomUUID(),
    subjectType: "agent",
    // The chat's agent, its ID as `chatAuthority` checked it.
    subjectId: scope.agentId,
    objectType: "connection",
    objectId: object.connectionId,
    resource: object.resource ?? null,
    teams: null,
    // Sorted, so the same actions asked for again read the same.
    actions: JSON.stringify(actions.toSorted()),
    binding,
    status: "requested",
    requestedBy: scope.personId,
    requestedAt: new Date(),
    grantedBy: null,
    grantedAt: null,
    revokedBy: null,
    revokedAt: null,
    requestedVia: {
      type: "agent",
      agentId: scope.agentId,
      onBehalfOf: scope.personId,
      workspaceId: scope.workspaceId,
      chatId: scope.chatId,
    },
    ...chatRefOf(scope),
    reason,
    personal: true,
  };
  const permission = toPermission(row);
  const db = drizzle(env.DB);
  const insert = insertWhere(
    db,
    permissions,
    row,
    sql`(SELECT count(*) FROM ${permissions} WHERE ${ofChat(permissions, scope)} AND status = 'requested') < ${maxWaitingRequests}
      AND NOT EXISTS (SELECT 1 FROM ${permissions} WHERE ${turnedDown(scope, row.objectId, row.actions)})
      AND NOT EXISTS (SELECT 1 FROM ${permissions} WHERE subject_type = 'agent' AND subject_id = ${row.subjectId} AND binding = ${binding} AND chat_id IS NULL AND status <> 'revoked')`
  );
  try {
    // Admitted last, with nothing slow left before the write.
    await admit?.();
    await auditedBatch(env, db, [
      insert,
      outboxedIfChanged(
        db,
        changeEntry(
          {
            userId: scope.personId,
            staff: false,
            actor: delegateActorOf(authority),
          },
          "permission.requested",
          permission
        )
      ),
    ]);
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw permissionErrors.create("permission.conflict", { binding });
    }
    throw error;
  }
  if ((await findRow(env, row.id)) === undefined) {
    throw await whyNotStored(env, {
      chat: scope,
      agentId: scope.agentId,
      objectId: row.objectId,
      actions: row.actions,
      binding,
    });
  }
  await waitingChanged(env, scope);
  return { id: permission.id, binding };
};

/**
 * The requests of `by`'s own chat `chat` that wait, oldest first, as its
 * page shows them. The caller has checked the chat is theirs.
 */
export const chatRequests = async (
  env: Env,
  by: Identity,
  chat: ChatRef
): Promise<ChatConnectionRequest[]> => {
  const rows = await drizzle(env.DB)
    .select()
    .from(permissions)
    .where(and(ofChat(permissions, chat), eq(permissions.status, "requested")))
    .orderBy(asc(permissions.requestedAt), asc(permissions.id));
  if (rows.length === 0) {
    return [];
  }
  const listed = await env.CONNECT.listConnections(await personOf(env, by));
  const named = new Map(listed.map((each) => [each.id, each]));
  return rows.map((row) => {
    const permission = toPermission(row);
    const connection = named.get(row.objectId);
    return {
      id: permission.id,
      connectionId: row.objectId,
      name: connection?.name ?? null,
      accountName: connection?.accountName ?? null,
      resource: row.resource,
      actions: permission.actions,
      binding: permission.binding,
      reason: row.reason,
      requestedAt: permission.requestedAt,
    };
  });
};

/**
 * Has `chat`'s agent go on by itself once its person `personId` decided the
 * last of what it asked for, and allowed any of it or connected what it
 * offered (`Workspace.goOn`): by the last they allowed, so two decided at
 * once start one turn. Read after the decision or the sign-in is stored, and
 * again as a turn ends in which there was any (session.ts). A failure is
 * logged: the decision stands.
 */
export const goOnOnceDecided = async (
  env: Env,
  personId: string,
  chat: ChatRef
): Promise<void> => {
  try {
    const stands = await drizzle(env.DB)
      .select({ id: permissions.id, grantedAt: permissions.grantedAt })
      .from(permissions)
      .where(and(ofChat(permissions, chat), ne(permissions.status, "revoked")))
      .orderBy(desc(permissions.grantedAt), desc(permissions.id));
    if (stands.some(({ grantedAt }) => grantedAt === null)) {
      return;
    }
    await callObject(async () => {
      await workspace(env, chat.workspaceId).goOn(
        chat.chatId,
        personId,
        stands[0]?.id
      );
    });
  } catch (error) {
    log.warn("chat.allowed_not_gone_on", { ...chat, ...errorFields(error) });
  }
};

/**
 * Has `personId`'s own chat `chatId` go on by itself once `signIn`, whose
 * callback finished, connected what its card offered them: told of it first,
 * then as once they allowed something (`goOnOnceDecided`). Nothing in a chat
 * that offered something else. A failure is logged: what they connected
 * stays.
 */
export const goOnConnected = async (
  env: Env,
  personId: string,
  chatId: ChatId,
  signIn: ChatSignIn
): Promise<void> => {
  const chat = { workspaceId: personalWorkspaceId(personId), chatId };
  let offered: boolean;
  try {
    offered = await callObject(
      async () =>
        await workspace(env, chat.workspaceId).connected(
          chatId,
          personId,
          signIn
        )
    );
  } catch (error) {
    log.warn("chat.connected_not_gone_on", { ...chat, ...errorFields(error) });
    return;
  }
  if (offered) {
    await goOnOnceDecided(env, personId, chat);
  }
};

/**
 * Grants or denies request `id` of `by`'s own chat `chat` (the caller has
 * checked the chat is theirs), as it was asked for: granting only a
 * request for their own personal connection, still connected and offered,
 * under a name nothing that holds everywhere has. Only from waiting, in one
 * conditional update with its audit event, while `by` is still a member:
 * a decided, forged or someone else's request, or one for a shared
 * connection (which its audience alone decides), is refused as if there
 * were none.
 */
const decide = async (
  env: Env,
  by: Identity,
  chat: ChatRef,
  id: string | undefined,
  decision: Decision
): Promise<Permission> => {
  const found = id === undefined ? undefined : await findRow(env, id);
  if (
    found === undefined ||
    found.workspaceId !== chat.workspaceId ||
    found.chatId !== chat.chatId ||
    found.requestedBy !== by.userId ||
    !found.personal
  ) {
    throw permissionErrors.create("permission.not_found");
  }
  const granting = decision === "granted";
  if (granting) {
    await requireOfferedConnection(
      env,
      await personOf(env, by),
      found.objectId
    );
    await requireNoBindingClash(env, found);
  }
  const db = drizzle(env.DB);
  const now = new Date();
  const [[decided]] = await auditedBatch(env, db, [
    db
      .update(permissions)
      .set(
        granting
          ? { status: "active", grantedBy: by.userId, grantedAt: now }
          : { status: "revoked", revokedBy: by.userId, revokedAt: now }
      )
      .where(
        and(
          eq(permissions.id, found.id),
          eq(permissions.status, "requested"),
          ofChat(permissions, chat),
          eq(permissions.requestedBy, by.userId),
          activeMember(env, by.userId),
          granting ? noBindingClash : undefined
        )
      )
      .returning(),
    outboxedIfChanged(
      db,
      changeEntry(by, decisionActions[decision], toPermission(found), {
        requestedBy: found.requestedBy,
      })
    ),
  ]);
  if (!decided) {
    if (granting) {
      await requireNoBindingClash(env, found);
    }
    throw permissionErrors.create("permission.not_requested");
  }
  const permission = toPermission(decided);
  await tellChat(env, permission, decision);
  await goOnOnceDecided(env, by.userId, chat);
  return permission;
};

/**
 * `decide`, with every refusal audited as the decision refused, and why:
 * someone trying a request that isn't theirs, one no longer waiting, or
 * one they may not grant.
 */
export const decideInChat = async (
  env: Env,
  by: Identity,
  chat: ChatRef,
  id: unknown,
  decision: Decision
): Promise<Permission> => {
  const parsed = permissionIdSchema.safeParse(id);
  try {
    return await decide(
      env,
      by,
      chat,
      parsed.success ? parsed.data : undefined,
      decision
    );
  } catch (error) {
    await keepAuditEvent(env, drizzle(env.DB), {
      actor: actorOf(by),
      action: decisionActions[decision],
      ...(parsed.success
        ? { target: { type: "permission", id: parsed.data } }
        : {}),
      detail: {
        workspace: chat.workspaceId,
        chat: chat.chatId,
        outcome: "refused",
        reason: isExpectedError(error) ? error.code : "internal.unexpected",
      },
    });
    throw error;
  }
};

/**
 * Revokes every chat's own permission `of` selects (chat `of.chat`'s, as
 * it is deleted, or all of person `of.requestedBy`'s chats', as they are
 * removed), waiting or granted, each audited with `why`, by `by`: none
 * outlives its chat or its person, one that landed just before included.
 */
export const revokeChatPermissions = async (
  env: Env,
  of: { chat: ChatRef } | { requestedBy: string },
  by: { userId: string | null; actor: AuditActor },
  why: "chat_deleted" | "person_removed"
): Promise<void> => {
  const db = drizzle(env.DB);
  const selected =
    "chat" in of
      ? ofChat(permissions, of.chat)
      : and(
          eq(permissions.requestedBy, of.requestedBy),
          isNotNull(permissions.chatId)
        );
  await auditedBatch(
    env,
    db,
    revokedWhere(
      db,
      by,
      and(selected, inArray(permissions.status, ["requested", "active"])),
      why
    )
  );
};
