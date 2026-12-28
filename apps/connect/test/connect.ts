/**
 * Calls connect the way core does: with a capability core signed for
 * exactly that call. Connections are set up in connect's registry directly,
 * as the flows that create them (OAuth, a key) would leave them.
 */
import {
  mcpConnectorSource,
  urlConnectorFields,
} from "@grasp-os/compiler/connector-source";
import {
  classByRules,
  connectorManifestSchema,
} from "@grasp-os/runtime/connector";
import { auditEventSchema } from "@grasp-os/shared/audit";
import type { AuditEvent } from "@grasp-os/shared/audit";
import { capabilityErrors, signCapability } from "@grasp-os/shared/capability";
import type { CapabilityScope } from "@grasp-os/shared/capability";
import { connectErrors } from "@grasp-os/shared/connect";
import type {
  ConnectResult,
  connectCallSchema,
} from "@grasp-os/shared/connect";
import type { ConnectionPerson } from "@grasp-os/shared/connection-person";
import type { StartConnection } from "@grasp-os/shared/connections";
import { connectionErrors } from "@grasp-os/shared/connections-api";
import type { ToolChoice } from "@grasp-os/shared/connector-tools";
import { fromBase64Url, toBase64Url } from "@grasp-os/shared/encoding";
import { authoritySchema } from "@grasp-os/shared/permissions";
import type { Authority } from "@grasp-os/shared/permissions";
import { roleErrors } from "@grasp-os/shared/roles";
import { createExecutionContext } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { beforeEach } from "vite-plus/test";
import { z } from "zod";

import { runClockTasks } from "../../../packages/workerflow/test/clock-tasks.ts";
import { clockTasks, report } from "../src/clock.ts";
import { nativeConnector } from "../src/connectors/bundled-connectors.ts";
import { classesOnByDefault } from "../src/credentials/provider-rights.ts";
import { apiKeyExpiresAt, firstTokens } from "../src/credentials/tokens.ts";
import { vaultFor } from "../src/credentials/vault.ts";
import {
  auditOutbox,
  connectionTokens,
  connectionToolChoices,
  connections,
  connectorVersions,
  connectors,
} from "../src/db/schema.ts";
import Connect from "../src/index.ts";
import { keepToolList, keptTools } from "../src/mcp/mcp-connectors.ts";
import { keyRow, serverColumns } from "../src/mcp/server-providers.ts";
import type { Account, fakeProviders } from "./oauth-provider.ts";
import { acmeDomain, acmeTenant, testServerKey } from "./provider-config.ts";

type ConnectionRow = typeof connections.$inferInsert;

/** The URL of the MCP server behind the test connections. */
export const serverUrl = "https://mail.example/mcp";

/**
 * The connector the test connections are to: one an admin made from
 * `serverUrl`, signed in to with a key in `x-api-key`.
 */
export const mailConnector = "mcp_6d61696c0000000000000000000000aa";

/**
 * Adds `mailConnector`, unless it is there, as `addConnector` leaves one:
 * its version, with the manifest its generated code makes, and its row.
 * Its code isn't run again for a call, so none is kept.
 */
const addMailConnector = async (): Promise<void> => {
  const db = drizzle(env.DB);
  const there = await db
    .select({ id: connectors.id })
    .from(connectors)
    .where(eq(connectors.id, mailConnector))
    .get();
  if (there !== undefined) {
    return;
  }
  const fields = urlConnectorFields(mailConnector, {
    name: "Mail",
    url: serverUrl,
    auth: { kind: "header", header: "x-api-key" },
  });
  const version = `version-${crypto.randomUUID()}`;
  const now = new Date();
  await db.batch([
    db.insert(connectorVersions).values({
      id: version,
      connector: mailConnector,
      source: mcpConnectorSource(fields),
      code: "",
      manifest: connectorManifestSchema.parse({
        name: mailConnector,
        title: fields.title,
        provider: mailConnector,
        scopes: [],
        hosts: [],
        credentialHosts: [],
        actions: {},
        mcp: fields.mcp,
      }),
      provenance: { generatedBy: "platform", from: "url", compiler: "test" },
      createdBy: "user-admin",
      createdAt: now,
    }),
    db.insert(connectors).values({
      id: mailConnector,
      ...serverColumns(serverUrl),
      version,
      ...keyRow("x-api-key"),
      createdBy: "user-admin",
      createdAt: now,
    }),
  ]);
};

/**
 * A shared connection to `mailConnector`, holding `testServerKey`, unless
 * `fields` say otherwise, its server's tool list read and kept as
 * connecting does (`keepToolList`), but for the event that records it: a
 * test's events are its own. One to another server is its row alone.
 */
export const addConnection = async (
  fields: Partial<ConnectionRow> = {}
): Promise<string> => {
  const id = fields.id ?? `connection-${crypto.randomUUID()}`;
  const now = new Date();
  const row: ConnectionRow = {
    provider: mailConnector,
    scope: "shared",
    status: "active",
    serverKind: "connector",
    server: mailConnector,
    createdAt: now,
    updatedAt: now,
    ...fields,
    id,
  };
  const db = drizzle(env.DB);
  if (row.serverKind !== "connector" || row.server !== mailConnector) {
    await db.insert(connections).values(row);
    return id;
  }
  await addMailConnector();
  const vault = await vaultFor(env);
  if (vault === undefined) {
    throw new Error("Connect's tests run with a token key");
  }
  await db.batch([
    db.insert(connections).values(row),
    db
      .insert(connectionTokens)
      .values(
        await firstTokens(
          vault,
          id,
          { apiKey: testServerKey, expiresAt: apiKeyExpiresAt },
          now
        )
      ),
  ]);
  await keepToolList(env, id);
  await db
    .delete(auditOutbox)
    .where(
      sql`json_extract(${auditOutbox.event}, '$.action') = 'connector.tools.changed' AND json_extract(${auditOutbox.event}, '$.target.id') = ${id}`
    );
  return id;
};

/**
 * Makes the kept tool list of `connectionId` stale, so its next call reads
 * its server's list again before anything else.
 */
export const staleToolList = async (connectionId: string): Promise<void> => {
  await drizzle(env.DB)
    .update(connections)
    .set({ toolListFreshUntil: new Date(0) })
    .where(eq(connections.id, connectionId));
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
    // Core signs an agent's pointed mailboxes into every capability of it,
    // none when nothing is pointed (core's bindings/bindings.ts
    // `capabilityFor`).
    {
      ...(authority.subject.type === "agent" ? { mailboxes: [] } : {}),
      ...scope,
    },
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

const claimsRecordSchema = z.record(z.string(), z.unknown());

/**
 * `token` with its claims changed by `change`, made again with `key` as
 * `signCapability` makes one, past the schema it signs by: a token a core
 * that left the schema behind would send.
 */
export const remadeAs = async (
  token: string,
  change: (claims: Record<string, unknown>) => Record<string, unknown>,
  key: string = env.CAPABILITY_SIGNING_KEY
): Promise<string> => {
  const [payload = ""] = token.split(".");
  const claims = claimsRecordSchema.parse(
    JSON.parse(new TextDecoder().decode(fromBase64Url(payload)))
  );
  const remade = toBase64Url(
    new TextEncoder().encode(JSON.stringify(change(claims)))
  );
  const mac = await crypto.subtle.sign(
    "HMAC",
    await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(key),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"]
    ),
    new TextEncoder().encode(`grasp-os capability v1\n${remade}`)
  );
  return `${remade}.${toBase64Url(new Uint8Array(mac))}`;
};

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
      ...call,
      ...signed,
    }),
  });

/**
 * Stores `choice` for `tool` of `connectionId`, as its admin or owner
 * would on its page (calls/tool-choices.ts), by `chosenBy`.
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
 * change something or is paid, which can't be Read. A suite's as its
 * release declares it; a connector's by the rules over its list as kept;
 * nothing for a tool not kept.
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
    return declared.readOnly && declared.paid !== true ? "read" : "write";
  }
  // As kept when it was added. A test of a tool not kept chooses it with
  // `choose`.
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
 * such as without its token key: the same Worker, through its RPC
 * methods.
 */
export const connectWith = (vars: Partial<Env>): Connect =>
  new Connect(createExecutionContext(), { ...env, ...vars });

/** Record what the real loader runs, starting with a cold cache for this test. */
export const trackRunners = () => {
  const prefix = crypto.randomUUID();
  const kept: WorkerLoaderWorkerCode[] = [];
  const fresh: WorkerLoaderWorkerCode[] = [];
  const loader: WorkerLoader = {
    get(key, getCode) {
      return env.LOADER.get(
        key === null ? null : `${prefix}:${key}`,
        async () => {
          const code = await getCode();
          (key === null ? fresh : kept).push(code);
          return code;
        }
      );
    },
    load(code) {
      fresh.push(code);
      return env.LOADER.load(code);
    },
  };
  const via = connectWith({ RUNTIME_PROFILE: "cloudflare", LOADER: loader });
  const loads = () => ({ kept: kept.length, fresh: fresh.length });
  return { via, loader, kept, fresh, loads };
};

/** A method of an index, as a steered one calls on to it. */
export type IndexMethod = (...args: unknown[]) => Promise<unknown>;

/**
 * Connect, each sync index it reaches steered: a method `steer` names
 * runs as it says, given the index's own.
 */
export const steeredIndexes = (
  steer: Partial<
    Record<string, (own: IndexMethod, args: unknown[]) => Promise<unknown>>
  >,
  vars: Partial<Env> = {}
) =>
  connectWith({
    ...vars,
    SYNC_INDEX: new Proxy(env.SYNC_INDEX, {
      get: (namespace, property): unknown =>
        property === "getByName"
          ? (name: string) =>
              new Proxy(namespace.getByName(name), {
                get: (stub, method): unknown => {
                  const own: unknown = Reflect.get(stub, method, stub);
                  if (typeof own !== "function") {
                    return own;
                  }
                  const call: IndexMethod = async (...args) => {
                    const answer: unknown = await Reflect.apply(
                      own,
                      stub,
                      args
                    );
                    return answer;
                  };
                  const steered =
                    typeof method === "string" ? steer[method] : undefined;
                  return steered === undefined
                    ? call
                    : async (...args: unknown[]) => await steered(call, args);
                },
              })
          : Reflect.get(namespace, property, namespace),
    }),
  });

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

/** Lifts the connection's pause, as the time it asked to wait passing would. */
export const pauseWaitedOut = async (connectionId: string): Promise<void> => {
  await setPause(connectionId, null);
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

/**
 * What a started flow asks the provider: where, and every parameter but
 * the state and the PKCE challenge, which are new for each flow.
 */
export const authorizationRequest = (url: URL) => ({
  endpoint: `${url.origin}${url.pathname}`,
  params: Object.fromEntries(
    [...url.searchParams]
      .filter(([name]) => name !== "state" && name !== "code_challenge")
      .toSorted(([one], [other]) => one.localeCompare(other))
  ),
});

/** The state a started flow carries through the browser. */
export const stateOf = (url: URL): string =>
  url.searchParams.get("state") ?? "";

/**
 * Finishes the flow `person` started at `url`, as their browser and core
 * would once `account` consented at the provider.
 */
export const finishFlow = async (
  providers: ReturnType<typeof fakeProviders>,
  person: ConnectionPerson,
  url: URL,
  account: Account,
  options: Pick<StartOptions, "classes" | "sharedMailbox"> = {}
): Promise<string> => {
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
 * Connects an account end to end, as `person`'s browser and core would:
 * start, consent at the provider as `account`, come back with the code.
 */
export const connectAccount = async (
  providers: ReturnType<typeof fakeProviders>,
  person: ConnectionPerson,
  account: Account,
  options: StartOptions = {}
): Promise<string> =>
  await finishFlow(
    providers,
    person,
    await startAs(person, { provider: account.provider, ...options }),
    account,
    options
  );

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
