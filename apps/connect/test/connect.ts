import { classByRules } from "@grasp-os/runtime/connector";
/**
 * Calls connect the way core does: with a capability core signed for
 * exactly that call. Connections are set up in connect's registry directly,
 * as the flows that create them (OAuth, Composio) would leave them.
 */
import { auditEventSchema } from "@grasp-os/shared/audit";
import type { AuditEvent } from "@grasp-os/shared/audit";
import { capabilityErrors, signCapability } from "@grasp-os/shared/capability";
import type { CapabilityScope } from "@grasp-os/shared/capability";
import {
  connectErrors,
  connectionErrors,
  sharedMailboxSchema,
} from "@grasp-os/shared/connect";
import type {
  ConnectionPerson,
  ConnectResult,
  StartConnection,
  ToolChoice,
  connectCallSchema,
} from "@grasp-os/shared/connect";
import { authoritySchema } from "@grasp-os/shared/permissions";
import type { Authority } from "@grasp-os/shared/permissions";
import { roleErrors } from "@grasp-os/shared/roles";
import { runClockTasks } from "@grasp-os/workerflow/clock";
import { createExecutionContext } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { beforeEach } from "vite-plus/test";
import type { z } from "zod";

import { nativeConnector } from "../src/bundled-connectors.ts";
import { clockTasks, report } from "../src/clock.ts";
import {
  connectionTokens,
  connectionToolChoices,
  connections,
} from "../src/db/schema.ts";
import Connect from "../src/index.ts";
import { keptTools } from "../src/mcp-connectors.ts";
import { classesOnByDefault } from "../src/provider-rights.ts";
import type { Account, fakeProviders } from "./oauth-provider.ts";
import { acmeDomain, acmeTenant } from "./provider-config.ts";

type ConnectionRow = typeof connections.$inferInsert;

/**
 * A Composio session as connect stores it for a connection: its ID, and
 * its MCP endpoint, as Composio answers it (`/tool_router/<id>/mcp`).
 */
export const composioSession = (id = `trs_${crypto.randomUUID()}`) => ({
  composioSessionId: id,
  server: `https://backend.composio.dev/tool_router/${id}/mcp`,
});

/** The session behind the test connections. */
const mailSession = composioSession("trs_mail");

/** The URL of the MCP server behind the test connections. */
export const serverUrl = mailSession.server;

/**
 * The tools an admin allowed on the test connections: every tool the
 * tests' servers have, and nothing more.
 */
export const allowedTools = [
  "mail.archive",
  "mail.bounce",
  "mail.draft",
  "mail.export",
  "mail.relay",
  "mail.list",
  "mail.mixed",
  "mail.open",
  "mail.photo",
  "mail.read",
  "mail.search",
  "mail.send",
  "mail.unsure",
];

/**
 * A shared connection to `serverUrl` allowing `allowedTools`, unless
 * `fields` say otherwise.
 */
export const addConnection = async (
  fields: Partial<ConnectionRow> = {}
): Promise<string> => {
  const id = fields.id ?? `connection-${crypto.randomUUID()}`;
  const now = new Date();
  await drizzle(env.DB)
    .insert(connections)
    .values({
      provider: "mail",
      scope: "shared",
      status: "active",
      serverKind: "composio",
      ...mailSession,
      tools: JSON.stringify(allowedTools),
      createdAt: now,
      updatedAt: now,
      ...fields,
      id,
    });
  return id;
};

/**
 * An agent acting for `person`: in a workflow run unless `mode` says chat
 * (`interactive`), where connect holds writes for the person.
 */
export const agentFor = (
  person: string,
  agentId = "agent-chat",
  mode: Authority["mode"] = "workflow"
): Authority =>
  authoritySchema.parse({
    subject: { type: "agent", agentId },
    onBehalfOf: person,
    mode,
  });

/** An App's workflow acting for `person`. */
export const appFor = (person: string, appId = "app-crm"): Authority =>
  authoritySchema.parse({
    subject: { type: "app", appId },
    onBehalfOf: person,
    mode: "workflow",
    appVersion: 1,
  });

/** A call as core states it, with plain string IDs. */
export type Call = Omit<z.input<typeof connectCallSchema>, "capability">;

/** Where a chat's call comes from, as core signs it for connect to hold. */
export const chatOrigin: CapabilityScope["origin"] = {
  permissionId: "permission-mail",
  context: { type: "chat", workspaceId: "workspace-1", chatId: "chat-1" },
};

/**
 * Where a call by `authority` comes from, as core signs it: an agent's
 * from its chat, an App's from the App.
 */
export const originOf = (authority: Authority): CapabilityScope["origin"] =>
  authority.subject.type === "app"
    ? {
        permissionId: "permission-mail",
        context: { type: "app", appId: authority.subject.appId },
      }
    : chatOrigin;

/**
 * What core sends with a consent that comes back: the classes on now, as
 * a company has them until an admin changes them, and no shared mailbox.
 */
export const classesNow = {
  classes: [...classesOnByDefault],
  sharedMailbox: false,
};

/**
 * The mailbox a call names, as connect reads it for a native mail tool
 * (src/mailboxes.ts): its argument the manifest names as the tool's
 * resource. None for any other tool.
 */
const mailboxOf = async (
  call: Pick<Call, "connectionId" | "action" | "input">
): Promise<unknown> => {
  const connection = await drizzle(env.DB)
    .select({ server: connections.server, serverKind: connections.serverKind })
    .from(connections)
    .where(eq(connections.id, call.connectionId))
    .get();
  if (connection?.serverKind !== "native") {
    return undefined;
  }
  const actions = nativeConnector(connection.server)?.manifest.actions;
  const declared =
    actions !== undefined && Object.hasOwn(actions, call.action)
      ? actions[call.action]
      : undefined;
  const field = declared?.mail === undefined ? null : declared.resource;
  const { input } = call;
  if (
    field === null ||
    field === undefined ||
    typeof input !== "object" ||
    input === null ||
    Array.isArray(input) ||
    !Object.hasOwn(input, field)
  ) {
    return undefined;
  }
  return input[field];
};

/**
 * What core signs into every capability of an agent for itself, unless a
 * test says otherwise: the mailboxes its company pointed it at for its
 * person (core's bindings.ts), here those `named` names that are
 * addresses: a test's agent may use the mailbox it calls, as the
 * company's pointer would let it. Only the mail rules' own tests say
 * which mailboxes are pointed at.
 */
const signedFor = (
  authority: Authority,
  named: readonly unknown[]
): Pick<CapabilityScope, "mailboxes"> =>
  authority.subject.type === "agent"
    ? {
        mailboxes: named.flatMap((mailbox) => {
          const pointed = sharedMailboxSchema.safeParse(mailbox);
          return pointed.success ? [pointed.data] : [];
        }),
      }
    : {};

/** The capability core signs for `scope`, by `authority`. */
export const signedAs = async (
  authority: Authority,
  scope: CapabilityScope,
  key: string = env.CAPABILITY_SIGNING_KEY,
  now?: number
): Promise<string> =>
  await signCapability(
    key,
    authority,
    { ...signedFor(authority, [scope.resource]), ...scope },
    now
  );

/** The capability core would sign for `call` by `authority`. */
export const capabilityFor = async (
  authority: Authority,
  call: Call,
  key: string = env.CAPABILITY_SIGNING_KEY,
  now?: number
): Promise<string> =>
  await signedAs(
    authority,
    { origin: originOf(authority), classesOn: classesNow.classes, ...call },
    key,
    now
  );

/**
 * What core signs into a capability besides the call itself; the origin
 * is `originOf` the authority unless it says another.
 */
export type Signed = Partial<
  Pick<
    CapabilityScope,
    | "readOnly"
    | "toolClass"
    | "origin"
    | "decision"
    | "heldUntil"
    | "chatApp"
    | "mailboxes"
    | "resources"
    | "classesOn"
  >
>;

/**
 * Makes `call` for `authority`, as core does: with a capability that also
 * says what `signed` says (whether the caller may only read, where it
 * comes from), none of which the call itself names. Nothing is chosen for
 * its tool (`callAs` chooses).
 */
export const callAsIs = async (
  authority: Authority,
  call: Call,
  signed: Signed = {},
  connect: Pick<Connect, "call"> = exports.default
): Promise<ConnectResult> =>
  await connect.call({
    ...call,
    capability: await signedAs(authority, {
      origin: originOf(authority),
      classesOn: classesNow.classes,
      ...signedFor(authority, [call.resource, await mailboxOf(call)]),
      ...call,
      ...signed,
    }),
  });

/**
 * Stores `choice` for `tool` of `connectionId`, as its admin or owner
 * would on its page (tool-choices.ts), by `chosenBy`.
 */
export const choose = async (
  connectionId: string,
  tool: string,
  choice: ToolChoice,
  chosenBy = "user-admin"
): Promise<void> => {
  await drizzle(env.DB)
    .insert(connectionToolChoices)
    .values({ connectionId, tool, choice, chosenBy, chosenAt: new Date() })
    .onConflictDoUpdate({
      target: [connectionToolChoices.connectionId, connectionToolChoices.tool],
      set: { choice, chosenBy, chosenAt: new Date() },
    });
};

/**
 * What an admin or owner allowing `tool` of `connection` as what it is
 * would choose: Read for a tool that only reads, Write for one that may
 * change something. A suite's as its release declares it; a connector's
 * by the rules over its list as kept; nothing for a tool not kept.
 */
const naturalChoice = async (
  connection: typeof connections.$inferSelect,
  tool: string
): Promise<ToolChoice | undefined> => {
  if (connection.serverKind === "native") {
    const actions = nativeConnector(connection.server)?.manifest.actions;
    const declared =
      actions !== undefined && Object.hasOwn(actions, tool)
        ? actions[tool]
        : undefined;
    if (declared === undefined) {
      return undefined;
    }
    return declared.readOnly ? "read" : "write";
  }
  // As kept, never read from its server here: a test's own list reads
  // stay the call's. A test of a tool not kept chooses it with `choose`.
  const keptList = await keptTools(env.DB, connection.id);
  const kept = keptList.find(({ name }) => name === tool);
  if (kept === undefined) {
    return undefined;
  }
  const toolClass = classByRules(kept, connection.scope);
  return toolClass === "read-own" ||
    toolClass === "read-company" ||
    toolClass === "read-others"
    ? "read"
    : "write";
};

/**
 * Makes `call` for `authority` as `callAsIs` does, the chat's agent's on a
 * connection to a connector or a suite with its tool allowed as what it
 * is (`naturalChoice`) unless a choice is stored for it: as its admin or
 * owner set it up. The gate's own tests choose with `choose` and call
 * with `callAsIs`.
 */
export const callAs = async (
  authority: Authority,
  call: Call,
  signed: Signed = {},
  connect: Pick<Connect, "call"> = exports.default
): Promise<ConnectResult> => {
  if (authority.subject.type === "agent") {
    const db = drizzle(env.DB);
    const [connection, chosen] = await Promise.all([
      db
        .select()
        .from(connections)
        .where(eq(connections.id, call.connectionId))
        .get(),
      db
        .select({ tool: connectionToolChoices.tool })
        .from(connectionToolChoices)
        .where(
          and(
            eq(connectionToolChoices.connectionId, call.connectionId),
            eq(connectionToolChoices.tool, call.action)
          )
        )
        .get(),
    ]);
    const choice =
      connection === undefined || chosen !== undefined
        ? undefined
        : await naturalChoice(connection, call.action);
    if (choice !== undefined) {
      await choose(call.connectionId, call.action, choice);
    }
  }
  return await callAsIs(authority, call, signed, connect);
};

/**
 * Connect as a deployment with `vars` in its env instead would run it,
 * such as without its Composio key: the same Worker, through its RPC
 * methods.
 */
export const connectWith = (vars: Partial<Env>): Connect =>
  new Connect(createExecutionContext(), { ...env, ...vars });

/**
 * Runs connect's clock tasks once, as its alarm does every minute, on an
 * env with `vars`, for now.
 */
export const runMaintenance = async (
  vars: Partial<Env> = {}
): Promise<void> => {
  await runClockTasks(
    { ...env, ...vars },
    clockTasks,
    "minute",
    Date.now(),
    report
  );
};

const setPause = async (connectionId: string, until: Date | null) => {
  await drizzle(env.DB)
    .update(connectionTokens)
    .set({ pausedUntil: until })
    .where(eq(connectionTokens.connectionId, connectionId));
};

/**
 * What `read` gives while the connection is paused, as a call its vendor
 * rate limited pauses it for every caller.
 */
export const whilePaused = async <T>(
  connectionId: string,
  read: () => Promise<T>
): Promise<T> => {
  await setPause(connectionId, new Date(Date.now() + 30_000));
  try {
    return await read();
  } finally {
    await setPause(connectionId, null);
  }
};

/** The code connect refused or failed with, or "ok" if it didn't. */
export const outcome = async (promise: Promise<unknown>): Promise<string> => {
  try {
    await promise;
    return "ok";
  } catch (error) {
    return (
      capabilityErrors.codeOf(error) ??
      connectErrors.codeOf(error) ??
      connectionErrors.codeOf(error) ??
      roleErrors.codeOf(error) ??
      String(error)
    );
  }
};

/**
 * A new person, as core names them to connect, signed in with Entra: tests
 * share the database, so each one has people, and accounts, of its own.
 */
export const someone = (
  role: ConnectionPerson["role"] = "user"
): ConnectionPerson => {
  const id = crypto.randomUUID();
  return {
    userId: `user-${id}`,
    role,
    staff: false,
    email: `person-${id}@acme.test`,
    accounts: [{ provider: "microsoft", subject: `oid-${id}` }],
  };
};

/**
 * The person's own account at `provider`: the one they sign in with, or,
 * where they sign in elsewhere, the one with their email.
 */
export const ownAccount = (
  person: ConnectionPerson,
  provider: Account["provider"] = "microsoft"
): Account => {
  const signIn = person.accounts.find((each) => each.provider === provider);
  return provider === "microsoft"
    ? {
        provider,
        tenant: acmeTenant,
        subject: signIn?.subject ?? `oid-${person.userId}`,
        email: person.email,
      }
    : {
        provider,
        tenant: acmeDomain,
        subject: signIn?.subject ?? `g-${person.userId}`,
        email: person.email,
      };
};

/** An account nobody signs in with, such as a shared mailbox. */
export const mailboxAccount = (
  provider: Account["provider"] = "microsoft"
): Account => {
  const id = crypto.randomUUID();
  return {
    provider,
    tenant: provider === "microsoft" ? acmeTenant : acmeDomain,
    subject: `mailbox-${id}`,
    email: `mailbox-${id}@acme.test`,
  };
};

/** The client's origin, where the provider sends the browser back. */
export const clientOrigin = "https://acme.grasp.test";

type StartOptions = Partial<Omit<StartConnection, "person">>;

/** Starts connecting, as core does for `person`: the provider URL. */
export const startAs = async (
  person: ConnectionPerson,
  options: StartOptions = {}
): Promise<URL> => {
  const provider = options.provider ?? "microsoft";
  const { url } = await exports.default.startConnection({
    person,
    provider,
    scope: "personal",
    origin: clientOrigin,
    tenant: provider === "microsoft" ? acmeTenant : acmeDomain,
    returnTo: "/connectors",
    ...options,
  });
  return new URL(url);
};

/** The state a started flow carries through the browser. */
export const stateOf = (url: URL): string =>
  url.searchParams.get("state") ?? "";

/**
 * Connects an account end to end, as `person`'s browser and core would:
 * start, consent at the provider as `account`, come back with the code.
 */
export const connectAccount = async (
  providers: ReturnType<typeof fakeProviders>,
  person: ConnectionPerson,
  account: Account,
  options: StartOptions = {}
): Promise<string> => {
  const url = await startAs(person, { provider: account.provider, ...options });
  // As core sends them back: what the consent started with.
  const { connectionId } = await exports.default.finishConnection({
    person,
    classes: options.classes ?? classesNow.classes,
    sharedMailbox: options.sharedMailbox ?? false,
    state: stateOf(url),
    code: providers.authorize(url.href, account),
  });
  return connectionId;
};

/**
 * Connect's audit outbox, emptied before each test of the file: `events()`
 * gives every event the test recorded so far, in the order core takes them.
 */
export const auditEvents = () => {
  beforeEach(async () => {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM audit_outbox"),
      env.DB.prepare("DELETE FROM audit_outbox_rejected"),
    ]);
  });
  return {
    events: async (): Promise<AuditEvent[]> => {
      const { results } = await env.DB.prepare(
        "SELECT event FROM audit_outbox ORDER BY rowid"
      ).all<{ event: string }>();
      return results.map(({ event }) =>
        auditEventSchema.parse(JSON.parse(event))
      );
    },
  };
};

/** The places picked on `connectionId` for its sync `feed`, as connect holds them. */
export const heldPicks = async (
  connectionId: string,
  feed: string
): Promise<string[]> => {
  const { results } = await env.DB.prepare(
    "SELECT place FROM sync_picks WHERE connection_id = ? AND feed = ?"
  )
    .bind(connectionId, feed)
    .all<{ place: string }>();
  return results.map(({ place }) => place);
};
