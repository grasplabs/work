import { isPaid } from "@grasp-os/runtime/connector";
import type { ConnectorManifest } from "@grasp-os/runtime/connector";
import { actorOf } from "@grasp-os/shared/audit";
import type { AuditDetailValue, AuditEntry } from "@grasp-os/shared/audit";
import {
  capabilityErrors,
  heldBindingSchema,
} from "@grasp-os/shared/capability";
import type {
  CapabilityClaims,
  HeldBinding,
} from "@grasp-os/shared/capability";
import type { ChatPlatform } from "@grasp-os/shared/chat-platforms";
import { connectCallSchema, connectErrors } from "@grasp-os/shared/connect";
import type { ConnectCall, PendingReference } from "@grasp-os/shared/connect";
import { connectionPersonSchema } from "@grasp-os/shared/connection-person";
import type { ConnectionPerson } from "@grasp-os/shared/connection-person";
import {
  attachmentsProperty,
  attachmentsSchema,
  shownAttachment,
} from "@grasp-os/shared/connector-attachments";
import type { AttachmentEntry } from "@grasp-os/shared/connector-attachments";
import {
  appDropRequestSchema,
  bindingDropRequestSchema,
  declineChatActionsSchema,
  endedRunsSchema,
  heldCallRequestSchema,
  heldInSchema,
  heldRequestSchema,
  unwaitedRequestSchema,
  refuseConfirmationSchema,
} from "@grasp-os/shared/held-actions";
import type {
  ActionDescription,
  HeldCall,
  HeldOutcome,
  PendingAction,
} from "@grasp-os/shared/held-actions";
import {
  editedInput,
  maxCallInputBytes,
  recipientPathOf,
} from "@grasp-os/shared/held-edits";
import type { HeldEdits } from "@grasp-os/shared/held-edits";
import type { Json } from "@grasp-os/shared/json";
import { errorFields, log } from "@grasp-os/shared/log";
import {
  codeSubjectId,
  codeSubjectOf,
  heldContextSchema,
} from "@grasp-os/shared/permissions";
import type { HeldContext } from "@grasp-os/shared/permissions";
import {
  and,
  asc,
  desc,
  eq,
  gt,
  isNull,
  lte,
  notExists,
  or,
  sql,
} from "drizzle-orm";
import type { Column, SQL, Table } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import { recordEventWith, recordEvents, recordEventsIf } from "../audit.ts";
import type { GuardedChange } from "../audit.ts";
import { providerName } from "../connectors/catalog.ts";
import type { Connection } from "../connectors/connections.ts";
import { manifestFor, manifestsFor } from "../connectors/connector-lookup.ts";
import type { Manifests } from "../connectors/connector-lookup.ts";
import {
  connections,
  erasedPeople,
  connectorVersions,
  idempotentCalls,
  pendingActions,
} from "../db/schema.ts";
import { erasureBegan, ownerErased } from "../erasure/erased-people.ts";
import { isPaidConnectorTool } from "../mcp/server-providers.ts";
import type { DecidedCall } from "./decisions.ts";
import { heldDeletions } from "./held-deletions.ts";
import { effectSubject, hashCall, isUnknown } from "./idempotency.ts";
import type { Kept } from "./idempotency.ts";

// Side effects that wait for their person (threat model R7). A side
// effect a person is there for (`interactive`: from chat, or from a person
// using an App) is stored here, exactly, bound to the person it acts for
// and to the connection's account, and connect returns a reference to it
// instead of carrying it out. The person sees it, with its exact input, through core,
// from their own session; confirming runs that stored input through the
// normal call path, with its idempotency key, and declining drops it.
// Nothing of it is left but the audit events and, for a chat's under a
// key connect made, its key, spent as declined (see `deletion`): never its
// input. As in the reference design,
// a held action waits until it is decided: it doesn't expire. Except one
// held in a chat on a chat platform (a Teams card scrolls away, and its
// days and values may have moved on): it ends when core said it does
// (`CapabilityClaims.heldUntil`, midnight of the company's day), and is
// then declined as expired (`expired`), pressed or not.
//
// A read that would visit web addresses its person didn't type (call.ts
// `visitsOf`) is a side effect too, held with those addresses, which its
// card names (`visits`), and so is a chat's call of a paid tool, whose card
// says it costs money (`paid`). A workflow run's side effect is never held: its
// code was reviewed, or it passes a decision.
//
// A held action is taken once: confirming and declining each delete its
// row, in one batch with their audit event, only while it is there, so of
// two decisions made at once exactly one wins (CN7). Unlike the reference
// design, a held action is bound to the one person it acts for (CN8).
//
// Confirming takes the row and claims the call's idempotency key as being
// sent in that same batch (`takeToSend`), so connect never knows of a held
// action nowhere: a read finds it waiting, being sent, or ended, by its key
// (`heldCall`, call.ts `heldOutcome`), and a repeat of the call finds the
// claim. The call runs only after that, so a crash in between leaves its
// claim, which past its timeout reads as of unknown outcome, never as
// not sent. A confirmed call refused before it went out (a tool blocked
// since, a connection paused) records why under a key connect made for a
// chat (`keyMadeFor`), its key spent so: the chat reads it ended unsent.
// Under a caller's own key it frees the key, as any call refused before
// sending does, so the same call made again is decided afresh.
//
// A held write that attaches files (GRA-887) keeps their digests only,
// as the rest of its input: name, type, size and SHA-256 of each, which is
// all its person is shown (`heldFilesOf`). The bytes are dropped when it is
// held and come again with the confirmation, read from the run by core;
// connect checks them against the digests before it takes the action, so
// bytes that differ (a file deleted or not the same) leave it waiting, and
// the only bytes sent are those its person was shown.
//
// A chat's held action may be confirmed with edits made on
// its card (`editedBy`): they come with the confirmation, which still
// names the input they were shown, and take its place before anything is
// checked or taken, so the call path checks, claims, sends and records the
// input as it runs. Only allowlisted existing text and recipient fields
// can change. Edits cannot add a property or file, and a mismatched
// shape leaves the action waiting as it was.
//
// The account fence (CN15) compares the connection's provider account.

type Row = typeof pendingActions.$inferSelect;

/** A held action, as connect keeps it: the row. */
export type HeldAction = Row;

const subjectOf = (row: Row) => codeSubjectOf(row.subjectType, row.subjectId);

/** The call a held action makes once confirmed. */
export const callOf = (row: Row): Omit<ConnectCall, "capability"> => {
  const input: unknown = JSON.parse(row.input);
  return connectCallSchema.omit({ capability: true }).parse({
    connectionId: row.connectionId,
    resource: row.resource ?? undefined,
    action: row.action,
    input,
    idempotencyKey: row.idempotencyKey,
    ...(row.stamp === null ? {} : { stamp: row.stamp }),
  });
};

/** `column` of `table`, named with its table wherever it is read. */
const of = (table: Table, column: Column): SQL =>
  sql`${table}.${sql.identifier(column.name)}`;

/** A connection's columns a list shows it by (`ShownConnection`). */
export const shownConnection = {
  provider: connections.provider,
  accountName: connections.accountName,
  serverKind: connections.serverKind,
  server: connections.server,
  // A URL-made connector's title, as its one version's manifest says it,
  // for a connection to it, also once the connector was removed
  // (connectors/connector-removal.ts); a built-in's is its manifest's, as
  // `manifestFor` finds it (`reachedName`).
  // Every column names its table, which the subquery would otherwise read
  // as its own.
  connectorName: sql<
    string | null
  >`(select json_extract(${of(connectorVersions, connectorVersions.manifest)}, '$.title') from ${connectorVersions} where ${of(connectorVersions, connectorVersions.connector)} = ${of(connections, connections.server)} and ${of(connectorVersions, connectorVersions.number)} is null)`,
};

/** A held action with its connection, as a list reads them together. */
const withConnection = { row: pendingActions, connection: shownConnection };

/** What a held action's connection is, if connect still has it. */
export type ShownConnection =
  | (Pick<Connection, "provider" | "accountName" | "serverKind" | "server"> & {
      connectorName?: string | null;
    })
  | null;

/** One value of a call's input, as a description shows it (`ActionDescription`). */
const shownValue = (value: Json): string | string[] => {
  if (typeof value === "string") {
    return value;
  }
  if (Array.isArray(value)) {
    const strings = value.filter((item) => typeof item === "string");
    if (strings.length === value.length) {
      return strings;
    }
  }
  return JSON.stringify(value, null, 2);
};

/**
 * The files a held call attaches (GRA-887), by digest: those its input
 * names, if it is a native action that takes files; nothing for any other
 * call; `unreadable` for an input that doesn't name them as the
 * platform's schema has them, which can't be confirmed. Its connector's
 * manifest is read from `manifests`, which looks each up once.
 */
export const heldFilesOf = async (
  manifests: Manifests,
  call: Pick<ConnectCall, "action" | "input">,
  connection: ShownConnection
): Promise<AttachmentEntry[] | "unreadable" | undefined> => {
  if (connection?.serverKind !== "native") {
    return undefined;
  }
  const manifest = await manifests(connection.server);
  if (
    manifest?.provider !== connection.provider ||
    !Object.hasOwn(manifest.actions, call.action) ||
    manifest.actions[call.action]?.takesFiles !== true
  ) {
    return undefined;
  }
  const { input } = call;
  const named =
    typeof input === "object" && input !== null && !Array.isArray(input)
      ? input[attachmentsProperty]
      : undefined;
  const entries = attachmentsSchema.safeParse(named ?? []);
  return entries.success ? entries.data : "unreadable";
};

/**
 * Whether the tool `action` is a paid one, as its connector declares now
 * (runtime's `isPaid`), so its card says the call costs money: a native
 * connector's, or a built-in's on its vendor's MCP server. Read from the
 * manifest, not kept with the held call: what it costs is the connector's
 * to say, and the call is held either way.
 */
const paidBy = async (
  manifests: Manifests,
  action: string,
  connection: ShownConnection
): Promise<true | undefined> => {
  if (connection === null) {
    return undefined;
  }
  if (connection.serverKind === "connector") {
    return isPaidConnectorTool(connection.server, action) ? true : undefined;
  }
  const manifest = await manifests(connection.server);
  return manifest?.provider === connection.provider && isPaid(manifest, action)
    ? true
    : undefined;
};

/** How a native connector's tool describes its calls, as its manifest says. */
type ToolDescribe = NonNullable<
  ConnectorManifest["actions"][string]["describe"]
>;

/**
 * How the tool `action` describes its calls: only a native connector's
 * tool does, in the manifest `manifests` finds (connectors/connector-lookup.ts
 * `manifestFor`): the release's, ours and reviewed, or a client's
 * connector's live version, its builder's words, which an admin approved.
 * Whatever a remote server says of its tools never is.
 */
const describedBy = async (
  manifests: Manifests,
  action: string,
  connection: ShownConnection
): Promise<ToolDescribe | undefined> => {
  if (connection?.serverKind !== "native") {
    return undefined;
  }
  const manifest = await manifests(connection.server);
  return manifest?.provider === connection.provider &&
    Object.hasOwn(manifest.actions, action)
    ? manifest.actions[action]?.describe
    : undefined;
};

/**
 * The held call as its tool describes it (`describedBy`). The values are
 * the stored input's own, so the person reads what will run.
 */
export const descriptionOf = async (
  manifests: Manifests,
  call: Pick<ConnectCall, "action" | "input">,
  connection: ShownConnection
): Promise<ActionDescription | undefined> => {
  const describe = await describedBy(manifests, call.action, connection);
  if (describe === undefined) {
    return undefined;
  }
  const { input } = call;
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return undefined;
  }
  const held: Readonly<Record<string, Json | undefined>> = input;
  const shown = new Set(describe.fields.map((field) => field.input));
  const files = await heldFilesOf(manifests, call, connection);
  return {
    title: describe.title,
    fields: describe.fields.flatMap((field) => {
      const value = Object.hasOwn(held, field.input)
        ? held[field.input]
        : undefined;
      if (value === undefined) {
        return [];
      }
      // Each attached file by name, type, size and digest, never its content.
      const shownValueOf =
        field.input === attachmentsProperty &&
        files !== undefined &&
        files !== "unreadable"
          ? files.map(shownAttachment)
          : shownValue(value);
      return [
        {
          input: field.input,
          label: field.label,
          value: shownValueOf,
        },
      ];
    }),
    complete: Object.keys(held).every((key) => shown.has(key)),
    ...(describe.shows === undefined ? {} : { shows: describe.shows }),
  };
};

/** A held read's web addresses, as `holdAction` keeps them. */
const visitsSchema = z.array(z.string().min(1)).min(1);

/**
 * The binding a held action pins, as stored: null when it came through
 * none, `unreadable` when what is stored doesn't read as one, which core
 * refuses to confirm.
 */
const bindingOf = (row: Row): HeldBinding | "unreadable" | null => {
  if (row.binding === null) {
    return null;
  }
  let stored: unknown;
  try {
    stored = JSON.parse(row.binding);
  } catch {
    return "unreadable";
  }
  const parsed = heldBindingSchema.safeParse(stored);
  return parsed.success ? parsed.data : "unreadable";
};

/**
 * The web addresses the held read `row` would visit, as it was held with
 * them; none for any other held call, or one whose stored list doesn't
 * read as one.
 */
const visitsOf = (row: Row): string[] => {
  if (row.visits === null) {
    return [];
  }
  let stored: unknown;
  try {
    stored = JSON.parse(row.visits);
  } catch {
    return [];
  }
  return visitsSchema.safeParse(stored).data ?? [];
};

/**
 * The held action `row`, as a decision on it is checked (decisions.ts):
 * whose it is and where it came from. One whose context or binding can't
 * be read has no origin, and can't be confirmed.
 */
export const decidedCallOf = (row: Row): DecidedCall => {
  const binding = bindingOf(row);
  let context: unknown;
  try {
    context = JSON.parse(row.context);
  } catch {
    context = undefined;
  }
  const parsed = heldContextSchema.safeParse(context);
  return {
    subjectType: row.subjectType,
    subjectId: row.subjectId,
    onBehalfOf: row.onBehalfOf,
    origin:
      binding === "unreadable" || !parsed.success
        ? null
        : {
            mode: row.mode,
            appVersion: row.appVersion,
            permissionId: row.permissionId,
            context: parsed.data,
            ...(binding === null ? {} : { binding }),
          },
  };
};

/**
 * The held action `row` with the fields its person changed on its card
 * (`edits`) in its input, and that input's own hash: the one its call is
 * claimed, sent and recorded under. Only a chat's own: an App's call keeps
 * the input its binding was approved for, and a held visit the addresses
 * its card names. Refused (`connect.invalid`) when one fits no field the
 * input holds; nothing is taken yet, so it waits as it was.
 */
export const editedBy = async (
  row: HeldAction,
  edits: HeldEdits | undefined,
  manifests: Manifests,
  connection: Connection
): Promise<HeldAction> => {
  if (edits === undefined) {
    return row;
  }
  if (
    row.binding !== null ||
    row.visits !== null ||
    decidedCallOf(row).origin?.context.type !== "chat"
  ) {
    throw connectErrors.create("connect.invalid");
  }
  // An email-shaped argument alone grants nothing. Only the native
  // manifest can identify this action as an email and name the To field
  // its card displays. A remote tool cannot opt in via its input or name.
  const recipients = edits.filter((edit) => "emails" in edit);
  if (recipients.length > 0) {
    const description = await describedBy(manifests, row.action, connection);
    const shows = description?.shows;
    const allowed =
      shows?.kind === "email" ? recipientPathOf(shows.to) : undefined;
    if (
      allowed === undefined ||
      recipients.some(
        ({ path }) => JSON.stringify(path) !== JSON.stringify(allowed)
      )
    ) {
      throw connectErrors.create("connect.invalid");
    }
  }
  const input = editedInput(row.input, edits);
  if (input === undefined) {
    throw connectErrors.create("connect.invalid");
  }
  // Account for escapes and multi-byte characters across the whole call
  // before spending the key, so the person can still shorten the text.
  if (new TextEncoder().encode(input).byteLength > maxCallInputBytes) {
    throw connectErrors.create("connect.input_too_large");
  }
  const edited = { ...row, input };
  return {
    ...edited,
    inputHash: await hashCall(row.resource, callOf(edited).input),
  };
};

/**
 * What a connection reaches, as people know it: its connector's name for a
 * connection to a connector, else its provider's (`providerName`).
 */
export const reachedName = async (
  env: Env,
  connection: NonNullable<ShownConnection>
): Promise<string> => {
  const connector =
    connection.serverKind === "connector"
      ? await manifestFor(env, connection.server)
      : undefined;
  return (
    connector?.manifest.title ??
    connection.connectorName ??
    (await providerName(env, connection))
  );
};

/** The connection's name for people: what it reaches, and its account. */
export const nameOf = async (
  env: Env,
  connection: ShownConnection
): Promise<string | null> => {
  if (connection === null) {
    return null;
  }
  const name = await reachedName(env, connection);
  return connection.accountName === null
    ? name
    : `${name} (${connection.accountName})`;
};

/**
 * What `row` shows its person, its connector's manifest read from
 * `manifests`: a list's, which looks each connector up once for all its
 * rows.
 */
const summaryOf = async (
  env: Env,
  manifests: Manifests,
  {
    row,
    connection,
  }: {
    row: Row;
    connection: ShownConnection;
  }
): Promise<PendingAction> => {
  const call = callOf(row);
  const [description, attachments, connectionName, paid] = await Promise.all([
    descriptionOf(manifests, call, connection),
    heldFilesOf(manifests, call, connection),
    nameOf(env, connection),
    paidBy(manifests, row.action, connection),
  ]);
  const visits = visitsOf(row);
  return {
    id: row.id,
    subject: subjectOf(row),
    appVersion: row.appVersion,
    mode: row.mode,
    context: heldContextSchema.parse(JSON.parse(row.context)),
    permissionId: row.permissionId,
    ...(visits.length === 0 ? {} : { visits }),
    ...(paid ? { paid } : {}),
    connectionId: row.connectionId,
    connectionName,
    resource: row.resource,
    action: row.action,
    ...(description === undefined ? {} : { description }),
    ...(attachments === undefined || attachments === "unreadable"
      ? {}
      : { attachments }),
    idempotencyKey: row.idempotencyKey,
    input: row.input,
    inputHash: row.inputHash,
    requestedAt: row.createdAt.toISOString(),
    ...(row.endsAt === null ? {} : { endsAt: row.endsAt.toISOString() }),
    binding: bindingOf(row),
  };
};

/** What a held action's events say of it: identifiers, never its input. */
const detailOf = (row: Row): Record<string, AuditDetailValue> => ({
  pendingActionId: row.id,
  action: row.action,
  resource: row.resource,
  subjectType: row.subjectType,
  subjectId: row.subjectId,
  onBehalfOf: row.onBehalfOf,
  mode: row.mode,
  inputHash: row.inputHash,
});

/**
 * Deleting one held action with `entry`, its event, only while it is still
 * there. With `spentAs` (why it won't run), a chat's held action under a
 * key connect made (`madeKey`) spends its key in the same batch, so its
 * chat can be told it was declined (`heldCall`, `heldOutcome`): the key,
 * never the input. And so does an
 * App action's call through a resource binding, whose key core derived
 * from the action's call, but only when its person declined it: the same
 * call made again fails as declined. A dropped one leaves its key free.
 */
const deletion = (
  env: Env,
  row: HeldAction,
  entry: AuditEntry,
  spentAs?: string,
  /** What must still hold of it as it goes, read in the same transaction. */
  guard?: SQL
): GuardedChange => {
  const still =
    guard === undefined
      ? eq(pendingActions.id, row.id)
      : and(eq(pendingActions.id, row.id), guard);
  return {
    entry,
    from: pendingActions,
    where: sql`${still}`,
    writes: heldDeletions(env, sql`${still}`, spentAs),
  };
};

/** `deletion`, carried out: whether the held action was still there. */
const deleteWith = async (
  env: Env,
  row: HeldAction,
  entry: AuditEntry,
  spentAs?: string
): Promise<boolean> => {
  const [deleted = false] = await recordEventsIf(env, [
    deletion(env, row, entry, spentAs),
  ]);
  return deleted;
};

/**
 * Held actions one drop takes in one transaction: each its own few
 * statements (every one well within D1's 100 bound values), so a large
 * backlog goes in steady steps.
 */
const dropBatchSize = 50;

/**
 * Drops every held action `where` selects, each with a
 * `connection.action.dropped` event saying why: when its connection is
 * disconnected, or the person it waits for was removed. The rows hold
 * exact inputs, which nothing may keep once nobody can confirm them.
 * By `person`, or by core itself (`null`). Those whose day ended go as
 * `connection.action.expired` (`event`).
 */
export const dropPendingActions = async (
  env: Env,
  where: SQL,
  reason: string,
  person: ConnectionPerson | null,
  event:
    | "connection.action.dropped"
    | "connection.action.expired" = "connection.action.dropped"
): Promise<void> => {
  const actor = person === null ? { type: "system" as const } : actorOf(person);
  // A batch at a time until none are left: each batch deletes its rows with
  // their events in one transaction, and a drop that fails part way leaves
  // the rest for a retry (a disconnect again, or core's offboarding retry).
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- one batch at a time
    const rows = await drizzle(env.DB)
      .select()
      .from(pendingActions)
      .where(where)
      .orderBy(asc(pendingActions.createdAt))
      .limit(dropBatchSize);
    const [first, ...more] = rows.map((row) =>
      deletion(
        env,
        row,
        {
          actor,
          action: event,
          target: { type: "connection", id: row.connectionId },
          detail: { ...detailOf(row), reason },
        },
        reason,
        // Read again as each goes: one that no longer matches (its tool
        // allowed again meanwhile, say) stays.
        where
      )
    );
    if (first === undefined) {
      return;
    }
    // oxlint-disable-next-line no-await-in-loop -- one batch at a time
    await recordEventsIf(env, [first, ...more]);
    if (rows.length < dropBatchSize) {
      return;
    }
  }
};

/** A value to insert, as a column of the select that inserts it. */
const value = <T>(literal: T, column: string) => sql<T>`${literal}`.as(column);

/**
 * The idempotency key connect makes for a side effect held without one: a
 * chat's carries the chat, so the chat can later be told how the action
 * ended by the held action's ID alone (`heldCall`), and no other chat
 * can.
 */
const madeKey = (context: HeldContext, id: string): string =>
  context.type === "chat" ? `${context.chatId}:${id}` : id;

/**
 * Whether held action `row` is a chat's under the key connect made for it
 * (`madeKey`), by which its chat reads how it ended (`heldCall`).
 */
export const keyMadeFor = (row: Row): boolean => {
  const context = decidedCallOf(row).origin?.context;
  return (
    context?.type === "chat" && row.idempotencyKey === madeKey(context, row.id)
  );
};

/**
 * Holds a side effect for the person `claims` act for: the reference to
 * it, the one already held for this call if there is one. The same call
 * repeated with the same key finds the same held action; with another
 * input, it is refused.
 *
 * A call a person is there for may come without a key (`idempotencyKey`
 * null; call.ts refuses one no person is there for): it is held and taken
 * exactly once whatever its key, so connect makes one (`madeKey`). While
 * it waits, the same call made again (the same App or agent, person,
 * context, connection, action, resource and input) finds that held action
 * rather than holding a second: a model that asks twice doesn't get the
 * person two cards, and one slip of theirs two sends. Once it is decided, the
 * same call is a new action.
 */
export const holdAction = async (
  env: Env,
  claims: CapabilityClaims,
  connection: Connection,
  {
    input,
    inputHash,
    idempotencyKey,
    stamp,
    visits,
  }: {
    input: Record<string, Json>;
    inputHash: string;
    idempotencyKey: string | null;
    stamp: string | null;
    /** The web addresses a read held as a visit would visit (call.ts `visitsOf`). */
    visits: readonly string[];
  }
): Promise<PendingReference> => {
  const { authority, origin } = claims;
  // Null for a read with no grant, held because it would visit a web
  // address: core decides it by the same rule as the read.
  const { permissionId } = origin;
  const db = drizzle(env.DB);
  const { subject } = authority;
  const subjectType = effectSubject(subject);
  const subjectId = codeSubjectId(subject);
  const id = crypto.randomUUID();
  // Never a run's (`heldContextSchema`): what is held is a chat's or an
  // App's.
  const heldIn = heldContextSchema.parse(origin.context);
  const context = JSON.stringify(heldIn);
  const heldAt = Date.now();
  const sameCaller = and(
    eq(pendingActions.subjectType, subjectType),
    eq(pendingActions.subjectId, subjectId),
    eq(pendingActions.onBehalfOf, authority.onBehalfOf),
    eq(pendingActions.connectionId, connection.id),
    eq(pendingActions.action, claims.action)
  );
  // The call this one repeats: by its key, or, without one, by what it
  // would do and where it was asked, while it hasn't ended: asked again
  // the next day, it is a new action, with that day's end.
  const sameCall =
    idempotencyKey === null
      ? and(
          sameCaller,
          eq(pendingActions.inputHash, inputHash),
          eq(pendingActions.context, context),
          or(
            isNull(pendingActions.endsAt),
            gt(pendingActions.endsAt, new Date(heldAt))
          )
        )
      : and(sameCaller, eq(pendingActions.idempotencyKey, idempotencyKey));
  // Only while the connection is still active: a disconnect that dropped
  // its held actions a moment ago must not find a new one behind it.
  const [inserted] = await db
    .insert(pendingActions)
    .select(
      db
        .select({
          id: value(id, "id"),
          subjectType: value(subjectType, "subject_type"),
          subjectId: value(subjectId, "subject_id"),
          onBehalfOf: value(authority.onBehalfOf, "on_behalf_of"),
          mode: value(authority.mode, "mode"),
          appVersion: value(authority.appVersion ?? null, "app_version"),
          connectionId: value(connection.id, "connection_id"),
          accountId: value(connection.accountId, "account_id"),
          resource: value(claims.resource, "resource"),
          action: value(claims.action, "action"),
          idempotencyKey: value(
            idempotencyKey ?? madeKey(heldIn, id),
            "idempotency_key"
          ),
          input: value(JSON.stringify(input), "input"),
          inputHash: value(inputHash, "input_hash"),
          permissionId: value(permissionId, "permission_id"),
          context: value(context, "context"),
          createdAt: value(heldAt, "created_at"),
          binding: value(
            origin.binding === undefined
              ? null
              : JSON.stringify(origin.binding),
            "binding"
          ),
          stamp: value(stamp, "stamp"),
          endsAt: value(claims.heldUntil ?? null, "ends_at"),
          chatApp: value(claims.chatApp ? 1 : 0, "chat_app"),
          visits: value(
            visits.length === 0 ? null : JSON.stringify(visits),
            "visits"
          ),
        })
        .from(connections)
        .where(
          and(
            eq(connections.id, connection.id),
            eq(connections.status, "active"),
            // Never for someone whose erasure began, on any connection:
            // a held action asks them, so it is theirs
            // (erasure/person-erasure.ts).
            sql`NOT ${erasureBegan(authority.onBehalfOf)}`,
            // In the one statement, so of two such calls at once one is
            // held and the other finds it. A call with a key is kept to
            // one by the unique index on it.
            idempotencyKey === null
              ? notExists(db.select().from(pendingActions).where(sameCall))
              : undefined
          )
        )
    )
    .onConflictDoNothing()
    .returning({ id: pendingActions.id });
  if (inserted !== undefined) {
    return inserted;
  }
  // The same call, held before: the same action, unless its input changed.
  const held = await db.select().from(pendingActions).where(sameCall).get();
  if (held === undefined) {
    // Nothing inserted and nothing held: the person it acts for is being
    // erased, the connection went inactive, or the held call was taken
    // (decided) a moment ago, and a repeat finds its outcome.
    const [erased] = await db
      .select({ userId: erasedPeople.userId })
      .from(erasedPeople)
      .where(eq(erasedPeople.userId, authority.onBehalfOf));
    if (erased !== undefined) {
      throw capabilityErrors.create("capability.invalid", {
        reason: "scope",
      });
    }
    const now = await db
      .select({ status: connections.status })
      .from(connections)
      .where(eq(connections.id, connection.id))
      .get();
    throw connectErrors.create(
      now?.status === "active"
        ? "connect.call_in_progress"
        : "connect.connection_inactive"
    );
  }
  if (held.inputHash !== inputHash) {
    throw connectErrors.create("connect.idempotency_conflict");
  }
  return { id: held.id };
};

type Decision = "confirm" | "decline";

/**
 * A person's decision's event, naming the chat platform they decided on
 * (`via`, a press on a Teams card) when it wasn't Grasp's own app.
 */
const decisionEvent = (
  person: ConnectionPerson,
  action: string,
  connectionId: string | undefined,
  detail: Record<string, AuditDetailValue>,
  via?: ChatPlatform
): AuditEntry => ({
  actor: actorOf(person, via),
  action,
  target:
    connectionId === undefined
      ? undefined
      : { type: "connection", id: connectionId },
  detail,
});

/**
 * Records a decision that was refused (not the person's, gone, changed);
 * if that fails too, it is logged: the person learns why it was refused.
 */
export const auditRefusedDecision = async (
  env: Env,
  person: ConnectionPerson,
  decision: Decision,
  id: string,
  reason: string,
  row?: HeldAction,
  via?: ChatPlatform
): Promise<void> => {
  try {
    await recordEvents(env, [
      decisionEvent(
        person,
        `connection.action.${decision}_refused`,
        row?.connectionId,
        {
          ...(row === undefined ? {} : detailOf(row)),
          pendingActionId: id,
          reason,
        },
        via
      ),
    ]);
  } catch (error) {
    log.error("audit.record_failed", errorFields(error));
  }
};

/**
 * The held action `id`, waiting for `person`: only their own. Refused (and
 * recorded) as not found otherwise, so nobody learns of another's.
 */
export const heldFor = async (
  env: Env,
  person: ConnectionPerson,
  id: string,
  decision: Decision,
  via?: ChatPlatform
): Promise<HeldAction> => {
  const row = await drizzle(env.DB)
    .select()
    .from(pendingActions)
    .where(eq(pendingActions.id, id))
    .get();
  const theirs = row !== undefined && row.onBehalfOf === person.userId;
  if (!theirs) {
    // The log names what was tried on; the caller learns nothing of it.
    await auditRefusedDecision(
      env,
      person,
      decision,
      id,
      "connect.pending_not_found",
      row,
      via
    );
    throw connectErrors.create("connect.pending_not_found");
  }
  return row;
};

/**
 * Takes the held action out of waiting, with its event, in one batch: only
 * while it is there, so it is taken at most once. Whether it was: one a
 * concurrent decision took first is left as that decision left it, and
 * nothing is recorded of this one.
 */
const decide = async (
  env: Env,
  person: ConnectionPerson,
  row: HeldAction,
  decision: Decision,
  via?: ChatPlatform
): Promise<boolean> =>
  await deleteWith(
    env,
    row,
    decisionEvent(
      person,
      decision === "confirm"
        ? "connection.action.confirmed"
        : "connection.action.declined",
      row.connectionId,
      detailOf(row),
      via
    ),
    decision === "decline" ? "declined" : undefined
  );

/**
 * A person's decision on the held action (`decide`): refused as not found,
 * and recorded as refused, when a concurrent decision took it first.
 */
export const takeHeldAction = async (
  env: Env,
  person: ConnectionPerson,
  row: HeldAction,
  decision: Decision,
  via?: ChatPlatform
): Promise<void> => {
  const taken = await decide(env, person, row, decision, via);
  if (!taken) {
    await auditRefusedDecision(
      env,
      person,
      decision,
      row.id,
      "connect.pending_not_found",
      row,
      via
    );
    throw connectErrors.create("connect.pending_not_found");
  }
};

/**
 * Declines the held action `id` of the person `userId` names that nothing
 * of core's waits on any more: whether this declined it. Core asks it
 * (`declineInConnect`, `declineHeld`) as the turn that held it ended, for
 * any reason, for a hold core couldn't keep, for one no turn waits on, and
 * for one it won't carry out (`refused`, which its event then names).
 * Core's own decline, its event naming the system, so it needs nothing of
 * the person but their ID: one who left is declined for all the same. One
 * gone already was decided, with its event (its person pressed its card,
 * its day ended, its connection was disconnected, an earlier try of this
 * declined it): this records nothing of it. Another person's is refused,
 * and recorded as refused. Core tells nobody what this answered, so a
 * press learns nothing of whether an ID is held.
 */
export const declineUnwaited = async (
  env: Env,
  request: unknown
): Promise<boolean> => {
  const parsed = unwaitedRequestSchema.safeParse(request);
  if (!parsed.success) {
    throw connectErrors.create("connect.invalid");
  }
  const { userId, id, refused } = parsed.data;
  const row = await drizzle(env.DB)
    .select()
    .from(pendingActions)
    .where(eq(pendingActions.id, id))
    .get();
  if (row === undefined) {
    return false;
  }
  const core = { type: "system" as const };
  const target = { type: "connection", id: row.connectionId };
  if (row.onBehalfOf !== userId) {
    try {
      await recordEvents(env, [
        {
          actor: core,
          action: "connection.action.decline_refused",
          target,
          detail: {
            ...detailOf(row),
            pendingActionId: id,
            reason: "connect.pending_not_found",
          },
        },
      ]);
    } catch (error) {
      log.error("audit.record_failed", errorFields(error));
    }
    throw connectErrors.create("connect.pending_not_found");
  }
  return await deleteWith(
    env,
    row,
    {
      actor: core,
      action: "connection.action.declined",
      target,
      detail: { ...detailOf(row), ...refused },
    },
    "declined"
  );
};

/** Whether the held action `row` has ended unconfirmed by `now`. */
export const hasEnded = (
  row: Pick<HeldAction, "endsAt">,
  now = Date.now()
): boolean => row.endsAt !== null && row.endsAt.getTime() <= now;

/**
 * Refuses (`connect.pending_expired`) confirming the held action `row`,
 * whose day ended: it is declined as expired there and then, by its
 * person's press (on chat platform `via`, if not Grasp's own app), with
 * its event, and its refused confirmation recorded. It runs nothing,
 * whatever else the press carries.
 */
export const refuseEnded = async (
  env: Env,
  person: ConnectionPerson,
  row: HeldAction,
  via?: ChatPlatform
): Promise<void> => {
  if (!hasEnded(row)) {
    return;
  }
  // Gone already if the clock or another press ended it meanwhile.
  await deleteWith(
    env,
    row,
    decisionEvent(
      person,
      "connection.action.expired",
      row.connectionId,
      { ...detailOf(row), reason: "expired" },
      via
    ),
    "expired"
  );
  await auditRefusedDecision(
    env,
    person,
    "confirm",
    row.id,
    "connect.pending_expired",
    row,
    via
  );
  throw connectErrors.create("connect.pending_expired");
};

/**
 * Takes the held action `row` its person confirmed, as it runs (with what
 * they changed, `editedBy`; `shownHash` says the input it waited with), and
 * claims its key as
 * being sent, with its event, in one batch, only while it is there, its
 * day not over (and its connection's owner isn't being erased): its row
 * goes and its key's claim comes in the same transaction (idempotency.ts
 * `claim`, as `kept` keeps it), so no read ever finds it nowhere. The
 * claim's time, which its call then holds (`adopt`); undefined when its
 * key had a call before that this one answers as a repeat. Refused as not
 * found, and recorded, when a concurrent decision took it first; as
 * expired (`refuseEnded`) when its day ended meanwhile.
 */
export const takeToSend = async (
  env: Env,
  person: ConnectionPerson,
  row: HeldAction,
  shownHash: string,
  kept: Kept,
  via?: ChatPlatform
): Promise<Date | undefined> => {
  const db = drizzle(env.DB);
  const now = Date.now();
  const still = sql`${and(
    eq(pendingActions.id, row.id),
    eq(pendingActions.inputHash, shownHash),
    or(isNull(pendingActions.endsAt), gt(pendingActions.endsAt, new Date(now))),
    sql`NOT ${ownerErased(row.connectionId)}`
  )}`;
  const claim = db
    .insert(idempotentCalls)
    .select(
      db
        .select({
          subjectType: pendingActions.subjectType,
          subjectId: pendingActions.subjectId,
          onBehalfOf: pendingActions.onBehalfOf,
          connectionId: pendingActions.connectionId,
          action: pendingActions.action,
          idempotencyKey: pendingActions.idempotencyKey,
          inputHash: sql<string>`${row.inputHash}`.as("input_hash"),
          state: sql<"running">`'running'`.as("state"),
          output: sql<null>`NULL`.as("output"),
          provenance: sql<null>`NULL`.as("provenance"),
          createdAt: sql<Date>`${now}`.as("created_at"),
          claimedAt: sql<Date>`${now}`.as("claimed_at"),
          // Never recovered: a call its person confirmed is held anew.
          connectorVersion: sql<null>`NULL`.as("connector_version"),
          resource: pendingActions.resource,
          input: sql<string | null>`${kept.input}`.as("input"),
          origin: sql<string>`${kept.origin}`.as("origin"),
          listId: sql<string>`${crypto.randomUUID()}`.as("list_id"),
        })
        .from(pendingActions)
        .where(still)
    )
    // Freed by its person for one more send of this input: taken again, as
    // `claim` takes it. Any other call under its key answers this one.
    .onConflictDoUpdate({
      target: [
        idempotentCalls.subjectType,
        idempotentCalls.subjectId,
        idempotentCalls.onBehalfOf,
        idempotentCalls.connectionId,
        idempotentCalls.action,
        idempotentCalls.idempotencyKey,
      ],
      set: {
        state: "running",
        createdAt: new Date(now),
        claimedAt: sql`max(${now}, ${idempotentCalls.claimedAt} + 1)`,
        connectorVersion: null,
        input: sql`excluded.input`,
        origin: sql`excluded.origin`,
      },
      setWhere: sql`${idempotentCalls.state} = 'freed' AND ${idempotentCalls.inputHash} = excluded.input_hash`,
    })
    .returning({ claimedAt: idempotentCalls.claimedAt });
  const {
    recorded,
    written: [claimed],
  } = await recordEventWith(
    env,
    [claim, db.delete(pendingActions).where(still)],
    decisionEvent(
      person,
      "connection.action.confirmed",
      row.connectionId,
      // The input it runs with; and, where its person changed it, the one
      // it waited with, by hash alone.
      row.inputHash === shownHash
        ? detailOf(row)
        : { ...detailOf(row), editedFrom: shownHash },
      via
    ),
    { from: pendingActions, where: still, read: "before" }
  );
  if (!recorded) {
    await refuseEnded(env, person, row, via);
    await auditRefusedDecision(
      env,
      person,
      "confirm",
      row.id,
      "connect.pending_not_found",
      row,
      via
    );
    throw connectErrors.create("connect.pending_not_found");
  }
  const [mine] = z
    .array(z.object({ claimedAt: z.coerce.date() }))
    .parse(claimed);
  return mine?.claimedAt;
};

/**
 * Declines every held action whose day ended by `at` (only held action
 * `id`, given one), each as `connection.action.expired` by core itself:
 * nobody can confirm them, so nothing keeps their inputs. Run by
 * connect's clock every minute, and by a chat reading one (`heldCall`).
 */
export const expireHeldActions = async (
  env: Env,
  at: Date,
  id?: string
): Promise<void> => {
  const ended = lte(pendingActions.endsAt, at);
  await dropPendingActions(
    env,
    id === undefined ? ended : sql`${and(eq(pendingActions.id, id), ended)}`,
    "expired",
    null,
    "connection.action.expired"
  );
};

/** Most held actions one list answers: the newest. */
const listLimit = 200;

/**
 * The held actions waiting for `person`, newest first, at most
 * {@link listLimit}: older ones wait on, and show once newer ones are
 * decided. Only those held where `heldIn` says, in the same statement
 * as the limit: Grasp's own list never loses one to a chat app's
 * (`pending_actions.chat_app`), nor a chat app's card to Grasp's.
 */
export const listPendingActions = async (
  env: Env,
  request: unknown,
  heldIn: unknown
): Promise<PendingAction[]> => {
  const parsed = connectionPersonSchema.safeParse(request);
  const where = heldInSchema.safeParse(heldIn);
  if (!parsed.success || !where.success) {
    throw connectErrors.create("connect.invalid");
  }
  const rows = await drizzle(env.DB)
    .select(withConnection)
    .from(pendingActions)
    .leftJoin(connections, eq(connections.id, pendingActions.connectionId))
    .where(
      and(
        eq(pendingActions.onBehalfOf, parsed.data.userId),
        // One whose day ended can only be declined as expired: never shown.
        or(
          isNull(pendingActions.endsAt),
          gt(pendingActions.endsAt, new Date())
        ),
        eq(pendingActions.chatApp, where.data === "chat_app")
      )
    )
    .orderBy(desc(pendingActions.createdAt), desc(pendingActions.id))
    .limit(listLimit);
  const manifests = manifestsFor(env);
  return await Promise.all(
    rows.map(async (row) => await summaryOf(env, manifests, row))
  );
};

/**
 * The held action `id` waiting for `person`, or `null`: never another's.
 */
export const pendingActionFor = async (
  env: Env,
  request: unknown
): Promise<PendingAction | null> => {
  const parsed = heldRequestSchema.safeParse(request);
  if (!parsed.success) {
    throw connectErrors.create("connect.invalid");
  }
  const { person, id } = parsed.data;
  const held = await drizzle(env.DB)
    .select(withConnection)
    .from(pendingActions)
    .leftJoin(connections, eq(connections.id, pendingActions.connectionId))
    .where(
      and(
        eq(pendingActions.id, id),
        eq(pendingActions.onBehalfOf, person.userId)
      )
    )
    .get();
  return held === undefined
    ? null
    : await summaryOf(env, manifestsFor(env), held);
};

/**
 * What a held action spent as declined (`deletion`, call.ts `carryOut`),
 * with why (`spentAs`), became: declined by its person, ended with its
 * day, or dropped unsent for any other reason (`failed`, with it).
 */
export const declinedAs = (
  why: string | null
):
  | { state: "declined" }
  | { state: "expired" }
  | { state: "failed"; reason: string; output: null } => {
  if (why === null || why === "declined") {
    return { state: "declined" };
  }
  return why === "expired"
    ? { state: "expired" }
    : { state: "failed", reason: why, output: null };
};

/**
 * How a held action whose key's row is `row` stands, by that row alone
 * (`HeldOutcome`'s state): being sent while its claim holds; of unknown
 * outcome once it was spent, or its claim outlived its timeout; declined,
 * expired, or dropped unsent with why (`failed`), as it was spent
 * without going out (`deletion`, call.ts `carryOut`).
 */
export const heldStateOf = (
  row: Pick<
    typeof idempotentCalls.$inferSelect,
    "state" | "output" | "claimedAt" | "createdAt"
  >,
  now: number
): HeldOutcome["state"] => {
  if (row.state === "running") {
    return isUnknown(row, now) ? "unknown" : "sending";
  }
  if (row.state === "declined") {
    return declinedAs(row.output).state;
  }
  if (row.state === "freed") {
    return "resolved";
  }
  return row.state;
};

/**
 * What a held call's card names it by, whatever became of it: its
 * connection's name, and its tool's own title and what its calls make
 * where its tool describes itself (`describedBy`).
 */
const shownCallOf = async (
  env: Env,
  action: string,
  connection: ShownConnection
): Promise<Pick<HeldCall, "connectionName" | "makes" | "title">> => {
  const [connectionName, describe] = await Promise.all([
    nameOf(env, connection),
    describedBy(manifestsFor(env), action, connection),
  ]);
  return {
    connectionName,
    ...(describe === undefined ? {} : { title: describe.title }),
    ...(describe?.shows === undefined ? {} : { makes: describe.shows.kind }),
  };
};

/**
 * Why a held call whose key's row is `row` failed, by that row alone, as
 * reading its outcome says (call.ts `heldOutcome`): it ran and failed
 * (`connect.action_failed`), or was dropped unsent, with why (`declinedAs`).
 */
const failedReasonOf = (
  row: Pick<typeof idempotentCalls.$inferSelect, "state" | "output">
): string | undefined => {
  if (row.state === "failed") {
    return "connect.action_failed";
  }
  if (row.state === "declined") {
    const declined = declinedAs(row.output);
    return declined.state === "failed" ? declined.reason : undefined;
  }
  return undefined;
};

/**
 * Which call a held action of a chat was (`ConnectApi.heldCall`), for the
 * chat whose agent asked for it, and how it stands. A chat's code has only
 * the ID its held call was answered with, so that finds it: while it
 * waits, the held action itself; once taken, the stored call under the key
 * connect made for it, which carries the chat (`madeKey`), and which a
 * confirmation claims in the very write that takes it (`takeToSend`), so
 * one of the two is always found. Anything else is not found: another
 * chat's, agent's or person's, and one held under its caller's own key.
 * How it stands says nothing the call read: what it answered is read
 * with a capability for the call (`heldOutcome`). One that waits names
 * when its day ends, if it does (`endsAt`): the chat that waits on it
 * wakes then; past that, this expires it (`expireHeldActions`) and reads
 * its stored call, so only a Confirm that took it first reads as sent.
 */
export const heldCall = async (
  env: Env,
  request: unknown
): Promise<HeldCall> => {
  const parsed = heldCallRequestSchema.safeParse(request);
  if (!parsed.success) {
    throw connectErrors.create("connect.invalid");
  }
  const { agentId, onBehalfOf, workspaceId, chatId, id } = parsed.data;
  const db = drizzle(env.DB);
  const idempotencyKey = madeKey({ type: "chat", workspaceId, chatId }, id);
  const waiting = await db
    .select({
      connectionId: pendingActions.connectionId,
      resource: pendingActions.resource,
      action: pendingActions.action,
      endsAt: pendingActions.endsAt,
      connection: shownConnection,
    })
    .from(pendingActions)
    .leftJoin(connections, eq(connections.id, pendingActions.connectionId))
    .where(
      and(
        eq(pendingActions.id, id),
        eq(pendingActions.subjectType, "agent"),
        eq(pendingActions.subjectId, agentId),
        eq(pendingActions.onBehalfOf, onBehalfOf),
        eq(pendingActions.idempotencyKey, idempotencyKey)
      )
    )
    .get();
  if (waiting !== undefined) {
    const { connection, endsAt, ...call } = waiting;
    const now = Date.now();
    if (!hasEnded(waiting, now)) {
      return {
        ...call,
        ...(await shownCallOf(env, call.action, connection)),
        idempotencyKey,
        state: "waiting",
        ...(endsAt === null ? {} : { endsAt: endsAt.getTime() }),
      };
    }
    // Past its day's end it can't be confirmed any more: expired here, as
    // connect's clock expires it, unless a Confirm took it first, still in
    // its day. Its stored call says which (spent as expired, or sent).
    await expireHeldActions(env, new Date(now), id);
  }
  const taken = await db
    .select({
      connectionId: idempotentCalls.connectionId,
      resource: idempotentCalls.resource,
      action: idempotentCalls.action,
      state: idempotentCalls.state,
      output: idempotentCalls.output,
      claimedAt: idempotentCalls.claimedAt,
      createdAt: idempotentCalls.createdAt,
      connection: shownConnection,
    })
    .from(idempotentCalls)
    .leftJoin(connections, eq(connections.id, idempotentCalls.connectionId))
    .where(
      and(
        eq(idempotentCalls.idempotencyKey, idempotencyKey),
        eq(idempotentCalls.subjectType, "agent"),
        eq(idempotentCalls.subjectId, agentId),
        eq(idempotentCalls.onBehalfOf, onBehalfOf)
      )
    )
    .get();
  if (taken === undefined) {
    throw connectErrors.create("connect.pending_not_found");
  }
  const state = heldStateOf(taken, Date.now());
  const reason = failedReasonOf(taken);
  return {
    connectionId: taken.connectionId,
    resource: taken.resource,
    action: taken.action,
    ...(await shownCallOf(env, taken.action, taken.connection)),
    idempotencyKey,
    state,
    ...(state === "failed" && reason !== undefined ? { reason } : {}),
  };
};

/**
 * The held action waiting under the call `claims` name, if one still is:
 * its ID.
 */
export const waitingUnder = async (
  env: Env,
  {
    authority,
    connectionId,
    resource,
    action,
    idempotencyKey,
  }: CapabilityClaims
): Promise<string | undefined> => {
  if (idempotencyKey === null) {
    return undefined;
  }
  const { subject } = authority;
  const held = await drizzle(env.DB)
    .select({ id: pendingActions.id, resource: pendingActions.resource })
    .from(pendingActions)
    .where(
      and(
        eq(pendingActions.subjectType, effectSubject(subject)),
        eq(pendingActions.subjectId, codeSubjectId(subject)),
        eq(pendingActions.onBehalfOf, authority.onBehalfOf),
        eq(pendingActions.connectionId, connectionId),
        eq(pendingActions.action, action),
        eq(pendingActions.idempotencyKey, idempotencyKey)
      )
    )
    .get();
  return held?.resource === resource ? held.id : undefined;
};

/** Most held actions one round of `declineChatActions` reads and declines. */
const declineChunk = 100;

/**
 * Declines every held action of one chat waiting for the person, as the
 * person declines one (`decide`, each with its event): a chunk at a time,
 * until none is left, so however many there are, none is missed and no
 * read is unbounded. One decided or dropped meanwhile (its person pressed
 * its card, its day ended, its connection was disconnected, another sweep
 * declined it) is gone already, which is what this wants: nobody was
 * refused, so this records nothing of it, and doesn't count it.
 * How many it declined.
 */
export const declineChatActions = async (
  env: Env,
  request: unknown
): Promise<number> => {
  const parsed = declineChatActionsSchema.safeParse(request);
  if (!parsed.success) {
    throw connectErrors.create("connect.invalid");
  }
  const { person, workspaceId, chatId } = parsed.data;
  let declined = 0;
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- a chunk at a time
    const rows = await drizzle(env.DB)
      .select()
      .from(pendingActions)
      .where(
        and(
          eq(pendingActions.onBehalfOf, person.userId),
          sql`json_extract(${pendingActions.context}, '$.type') = 'chat'`,
          sql`json_extract(${pendingActions.context}, '$.workspaceId') = ${workspaceId}`,
          sql`json_extract(${pendingActions.context}, '$.chatId') = ${chatId}`
        )
      )
      .limit(declineChunk);
    if (rows.length === 0) {
      return declined;
    }
    for (const row of rows) {
      // oxlint-disable-next-line no-await-in-loop -- one at a time, each recorded
      if (await decide(env, person, row, "decline")) {
        declined += 1;
      }
    }
  }
};

/**
 * Drops what connect keeps of the calls of the workflow runs core names,
 * whose retention is over (core's src/workflows/retention.ts): the inputs
 * of their calls of unknown outcome. A call's idempotency key starts with
 * its run's ID (`stepIdempotencyKey`), whatever App it reached.
 */
export const dropForEndedRuns = async (
  env: Env,
  request: unknown
): Promise<void> => {
  const parsed = endedRunsSchema.safeParse(request);
  if (!parsed.success) {
    throw connectErrors.create("connect.invalid");
  }
  if (parsed.data.runs.length === 0) {
    return;
  }
  // Each run's keys as a range of the key index: those starting with the
  // run's encoded ID and `:`, which `encodeURIComponent` never leaves in
  // an ID (nor `;`, the next character), so `abc` never takes `abcd`.
  const keyed = JSON.stringify(
    parsed.data.runs.map(({ runId }) => encodeURIComponent(runId))
  );
  // Its calls of unknown outcome stay obligations of their person (the
  // effect may have happened), but nothing keeps their inputs past the
  // run's retention either: listed on, by what they were, without it.
  // Only a run's own (`workflow` mode): a key of the same shape from
  // anywhere else keeps its input.
  await drizzle(env.DB)
    .update(idempotentCalls)
    .set({ input: null })
    .where(
      sql`${idempotentCalls.input} IS NOT NULL
        AND json_extract(${idempotentCalls.origin}, '$.mode') = 'workflow'
        AND rowid IN (SELECT called.rowid FROM json_each(${keyed}) AS run
          JOIN ${idempotentCalls} AS called
            ON called.idempotency_key >= run.value || ':'
              AND called.idempotency_key < run.value || ';')`
    );
};

/**
 * Drops every held action App `appId` made through resource binding
 * `bindingId`, which core revoked or replaced, or that any subject made
 * under connection permission `permissionId`, which core revoked:
 * recorded, by core itself, with reason `binding.revoked` or
 * `permission.revoked`.
 */
export const dropForBinding = async (
  env: Env,
  request: unknown
): Promise<void> => {
  const parsed = bindingDropRequestSchema.safeParse(request);
  if (!parsed.success) {
    throw connectErrors.create("connect.invalid");
  }
  const dropped = parsed.data;
  if ("permissionId" in dropped) {
    await dropPendingActions(
      env,
      sql`${pendingActions.permissionId} = ${dropped.permissionId}`,
      "permission.revoked",
      null
    );
    return;
  }
  await dropPendingActions(
    env,
    sql`${pendingActions.subjectType} = 'app' AND ${pendingActions.subjectId} = ${dropped.appId} AND json_extract(${pendingActions.binding}, '$.id') = ${dropped.bindingId}`,
    "binding.revoked",
    null
  );
};

/**
 * Declines every held action of App `appId`, which core removed: nobody
 * can confirm them, as nobody can one whose day ended, so they go the way
 * an expired one goes, each as `connection.action.expired` by core itself,
 * with reason `app.removed`, keeping none of their inputs.
 */
export const dropForRemovedApp = async (
  env: Env,
  request: unknown
): Promise<void> => {
  const parsed = appDropRequestSchema.safeParse(request);
  if (!parsed.success) {
    throw connectErrors.create("connect.invalid");
  }
  await dropPendingActions(
    env,
    sql`${pendingActions.subjectType} = 'app' AND ${pendingActions.subjectId} = ${parsed.data.appId}`,
    "app.removed",
    null,
    "connection.action.expired"
  );
};

/**
 * Drops one held action of an App's call through a resource binding that
 * core refused to confirm because the binding no longer serves it (a
 * drifted contract, a widened declaration): it could never be confirmed,
 * so it leaves its person's list, by core, recorded with reason
 * `binding.stale`. Its key stays free (`deletion`).
 */
export const dropStaleBinding = async (
  env: Env,
  request: unknown
): Promise<void> => {
  const parsed = heldRequestSchema.safeParse(request);
  if (!parsed.success) {
    throw connectErrors.create("connect.invalid");
  }
  const { person, id } = parsed.data;
  await dropPendingActions(
    env,
    sql`${pendingActions.id} = ${id} AND ${pendingActions.onBehalfOf} = ${person.userId} AND ${pendingActions.binding} IS NOT NULL`,
    "binding.stale",
    null
  );
};

/**
 * Records a confirmation core refused before signing it (the permission is
 * gone, the person has left, the context is invalid), under the person
 * core names from their session: the held action keeps waiting.
 */
export const refuseConfirmation = async (
  env: Env,
  request: unknown
): Promise<void> => {
  const parsed = refuseConfirmationSchema.safeParse(request);
  if (!parsed.success) {
    throw connectErrors.create("connect.invalid");
  }
  const { person, id, reason, via } = parsed.data;
  const row = await drizzle(env.DB)
    .select()
    .from(pendingActions)
    .where(eq(pendingActions.id, id))
    .get();
  await auditRefusedDecision(env, person, "confirm", id, reason, row, via);
};
