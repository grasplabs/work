import { classByRules, isNeverTool } from "@grasp-os/runtime/connector";
import type { ConnectorManifest } from "@grasp-os/runtime/connector";
import type { CapabilityClaims } from "@grasp-os/shared/capability";
import {
  connectErrors,
  connectionErrors,
  connectionOwnersSchema,
  allowReadToolsSchema,
  blockConnectorToolsSchema,
  blockSuiteToolsSchema,
  clientConnectorIdSchema,
  connectionToolChoicesRequestSchema,
  setToolChoicesSchema,
  suiteToolsRequestSchema,
  toolChoiceSchema,
  toolClassOf,
} from "@grasp-os/shared/connect";
import type {
  CompanyToolClass,
  ConnectionPerson,
  ConnectionToolChoice,
  ConnectorToolView,
  ToolChoice,
  ToolClass,
} from "@grasp-os/shared/connect";
import type { CodedError } from "@grasp-os/shared/errors";
import { isAdmin, roleErrors } from "@grasp-os/shared/roles";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { drizzle } from "drizzle-orm/d1";

import { oneRow, recordEventWith, recordEventIf } from "./audit.ts";
import type { GuardedChange } from "./audit.ts";
import { nativeConnectors, suiteRecord } from "./bundled-connectors.ts";
import { liveClientManifest } from "./client-connectors.ts";
import { auditRefusal, connectionEvent } from "./connection-audit.ts";
import type { Connection } from "./connections.ts";
import { manifestFor } from "./connector-lookup.ts";
import {
  clientConnectors,
  connections,
  connectionToolChoices,
  connectionTools,
  connectorBlockedTools,
  connectors,
  suiteBlockedTools,
} from "./db/schema.ts";
import {
  blockedToolsOf,
  keptTools,
  requireConnector,
} from "./mcp-connectors.ts";
import type { McpTool } from "./mcp.ts";

// What each tool of a connection to a connector (one made from a URL, or a
// vendor's MCP built-in) or to a native suite (Google Workspace, Microsoft
// 365) may do when the chat's agent calls it (GRA-2383): the second of its
// two gates, after the connection's audience, which core checks. An admin
// sets it for a shared connection, its owner for a personal one: Never,
// Read (a tool that only reads) or Write (a change, held for its person).
//
// The ways it can fail, which the tests start from: a tool nobody chose
// runs (the default is refused, and no migration chose any); a Read runs a
// tool that changes something, because it was chosen when the tool only
// read, or its server or release says otherwise now; a tool an admin
// blocked on its connector runs because its connection's owner chose it;
// someone other than the admin of a shared connection, or the owner of a
// personal one, sets a choice; a choice outlives its tool, kept for a tool
// its server lists again by that name, which may be another tool: every
// read of its connection's list that is kept, changed or not, clears each
// choice of a tool it doesn't hold, or the list kept until then didn't
// (but one emptied by signing in again, which keeps choices by name: one
// left from before this rule whose tool the first read after lists again
// stays, held as any Write or checked as any Read is at every call), in
// the batch that keeps the list
// and counted in its one `connector.tools.changed` (mcp-connectors.ts
// `currentList`; an unchanged list is kept alone only while no choice
// names a tool outside it, checked in that statement), and one
// landing for a tool dropped between its checks and its write is refused
// by the write's guard (`listed`); a read that fails, even in part, or
// one another read kept its list before, clears nothing, as a list cut
// off drops no tool; a change, or a refused one, leaves no trace. A tool
// that changes in place under its name keeps its choice: a Read is
// checked against the tool as listed now at every call, and a Write is
// always held for its person. Core asks the same choice before it
// signs a call (tool-classes.ts), and connect asks it again at every
// call, so a choice changed between the two is held to the one stored
// now. A client's connector's tools are its live version's: approving a
// version clears its connections' choices of tools it doesn't declare, in
// the approval's transaction (client-connectors.ts `choicesNotIn`), and a
// write of choices made with one version's tools is refused once the
// connector's revision moved on from the one read with them (`toolsAsRead`):
// another version, or none, made live since, even one live again.
//
// Composio's own choices stay in `connections.tools`, read by
// connections.ts, until GRA-2329 deletes Composio: this covers
// connections to connectors and native suites only.

/** Whether `connection`'s tools are chosen here: a connector's or a suite's. */
export const choosesTools = ({
  serverKind,
}: Pick<Connection, "serverKind">): boolean =>
  serverKind === "connector" || serverKind === "native";

/**
 * The stored choices of `ids`' tools, by connection, then tool, each as
 * an own property whatever the tool's name; a choice that isn't one is
 * left out, so it refuses as none does.
 */
const choicesOf = async (
  db: D1Database,
  ids: readonly string[]
): Promise<Map<string, Record<string, ToolChoice>>> => {
  if (ids.length === 0) {
    return new Map();
  }
  const rows = await drizzle(db)
    .select({
      connectionId: connectionToolChoices.connectionId,
      tool: connectionToolChoices.tool,
      choice: connectionToolChoices.choice,
    })
    .from(connectionToolChoices)
    .where(inArray(connectionToolChoices.connectionId, [...ids]));
  const byConnection = new Map<string, [string, ToolChoice][]>();
  for (const { connectionId, tool, choice } of rows) {
    const parsed = toolChoiceSchema.safeParse(choice);
    if (parsed.success) {
      byConnection.set(connectionId, [
        ...(byConnection.get(connectionId) ?? []),
        [tool, parsed.data],
      ]);
    }
  }
  return new Map(
    [...byConnection].map(([id, entries]) => [id, Object.fromEntries(entries)])
  );
};

/** The stored choice of `tool` on `connectionId`, if one is. */
const choiceOf = async (
  db: D1Database,
  connectionId: string,
  tool: string
): Promise<ToolChoice | undefined> => {
  const row = await drizzle(db)
    .select({ choice: connectionToolChoices.choice })
    .from(connectionToolChoices)
    .where(
      and(
        eq(connectionToolChoices.connectionId, connectionId),
        eq(connectionToolChoices.tool, tool)
      )
    )
    .get();
  return toolChoiceSchema.safeParse(row?.choice).data;
};

/** The names of the tools an admin blocked on the suite `provider`. */
const suiteBlockedOf = async (
  db: D1Database,
  provider: string
): Promise<Set<string>> => {
  const rows = await drizzle(db)
    .select({ name: suiteBlockedTools.name })
    .from(suiteBlockedTools)
    .where(eq(suiteBlockedTools.provider, provider));
  return new Set(rows.map(({ name }) => name));
};

/**
 * The tools an admin blocked over `connection`: on its connector, or on
 * its suite (by its provider). None for any other connection.
 */
const blockedOver = async (
  db: D1Database,
  connection: Pick<Connection, "serverKind" | "server" | "provider">
): Promise<Set<string>> => {
  if (connection.serverKind === "connector") {
    return await blockedToolsOf(db, connection.server);
  }
  return connection.serverKind === "native"
    ? await suiteBlockedOf(db, connection.provider)
    : new Set();
};

/**
 * Refuses a call of a suite's tool an admin blocked on the suite
 * (`connect.tool_blocked`), whoever makes it, before anything goes out:
 * the admin's last word, as a connector's block is (mcp-connectors.ts
 * `connectorAction`).
 */
export const requireSuiteUnblocked = async (
  db: D1Database,
  connection: Pick<Connection, "serverKind" | "server" | "provider">,
  action: string
): Promise<void> => {
  if (connection.serverKind !== "native") {
    return;
  }
  const blocked = await suiteBlockedOf(db, connection.provider);
  if (blocked.has(action)) {
    throw connectErrors.create("connect.tool_blocked");
  }
};

/** What `blockedOver` reads the blocks of `connection` by: its connector or its suite. */
const blocksOf = (
  connection: Pick<Connection, "serverKind" | "server" | "provider">
): string =>
  connection.serverKind === "connector"
    ? `connector:${connection.server}`
    : `native:${connection.provider}`;

/**
 * The stored choices of the connections to connectors and native suites
 * `request` names (`ConnectApi.toolChoices`), by connection, then tool:
 * `blocked` for a tool an admin blocked over it, which no choice allows.
 */
export const toolChoicesFor = async (
  env: Env,
  request: unknown
): Promise<Record<string, Record<string, ToolChoice | "blocked">>> => {
  const ids = connectErrors.parse(
    "connect.invalid",
    connectionOwnersSchema,
    request
  );
  if (ids.length === 0) {
    return {};
  }
  const rows = await drizzle(env.DB)
    .select({
      id: connections.id,
      serverKind: connections.serverKind,
      server: connections.server,
      provider: connections.provider,
    })
    .from(connections)
    .where(inArray(connections.id, ids));
  const chosenRows = rows.filter(choosesTools);
  // One read of the blocks of each connector or suite, however many of
  // its connections are asked for (`blocksOf`).
  const reads = new Map<string, Promise<Set<string>>>();
  for (const row of chosenRows) {
    if (!reads.has(blocksOf(row))) {
      reads.set(blocksOf(row), blockedOver(env.DB, row));
    }
  }
  const [chosen, blocked] = await Promise.all([
    choicesOf(
      env.DB,
      chosenRows.map(({ id }) => id)
    ),
    Promise.all(
      [...reads].map(async ([key, read]) => [key, await read] as const)
    ).then((read) => new Map(read)),
  ]);
  return Object.fromEntries(
    chosenRows.map((row) => {
      const { id } = row;
      const over = blocked.get(blocksOf(row)) ?? new Set<string>();
      return [
        id,
        Object.fromEntries([
          ...Object.entries(chosen.get(id) ?? {}).filter(
            ([tool]) => !over.has(tool)
          ),
          ...[...over].map((tool) => [tool, "blocked" as const]),
        ]),
      ];
    })
  );
};

/**
 * Whether a call by `claims` is held to its connection's choices: the
 * chat's agent's, as core's gate is, on a connection to a connector or a
 * native suite. Apps' and workflows' calls go by their approved grants.
 */
const heldToChoices = (
  claims: Pick<CapabilityClaims, "authority">,
  connection: Pick<Connection, "serverKind">
): boolean =>
  claims.authority.subject.type === "agent" && choosesTools(connection);

/**
 * The choice of `action` on `connection` a call by `claims` goes by, read
 * now, before anything is looked up or goes out: `connect.tool_off` for
 * one set to Never or that nobody chose. Undefined for a call that isn't
 * held to choices (`heldToChoices`).
 */
export const requireChosen = async (
  db: D1Database,
  claims: Pick<CapabilityClaims, "authority">,
  connection: Pick<Connection, "id" | "serverKind">,
  action: string
): Promise<Exclude<ToolChoice, "never"> | undefined> => {
  if (!heldToChoices(claims, connection)) {
    return undefined;
  }
  const choice = await choiceOf(db, connection.id, action);
  if (choice === undefined || choice === "never") {
    throw connectErrors.create("connect.tool_off");
  }
  return choice;
};

/**
 * Whether a tool of `toolClass` only reads: the one rule for Read, for a
 * connector's tool (its class by the rules) and a suite's (by what it
 * declares) alike, as core's tool-classes.ts reads the class.
 */
export const onlyReads = (toolClass: ToolClass): boolean =>
  toolClass === "read-own" ||
  toolClass === "read-company" ||
  toolClass === "read-others";

/**
 * `tool` as its choice lets it run (`requireChosen`): a Read only while
 * the tool only reads now (`readOnly`, a suite's by its class:
 * `onlyReads`; `connect.tool_not_read_only` otherwise); a Write as a
 * change, whatever the tool says of itself, so a call of it the person is
 * there for waits for them; as it is without a choice.
 */
export const asChosen = (
  tool: McpTool,
  choice: Exclude<ToolChoice, "never"> | undefined,
  readOnly: boolean = tool.readOnly
): McpTool => {
  if (choice === "read" && !readOnly) {
    throw connectErrors.create("connect.tool_not_read_only");
  }
  return choice === "write" ? { ...tool, readOnly: false } : tool;
};

/**
 * Each tool a native `connection` offers to choose for, without its
 * choice, as its connector's `manifest` declares it, and whether an admin
 * blocked it on the suite: refused when there is no manifest, or it is
 * another provider's.
 */
const nativeTools = async (
  env: Env,
  connection: Connection,
  manifest: ConnectorManifest | undefined
): Promise<Omit<ConnectionToolChoice, "choice">[]> => {
  if (manifest?.provider !== connection.provider) {
    throw connectErrors.create("connect.server_unavailable");
  }
  const blocked = await suiteBlockedOf(env.DB, connection.provider);
  return Object.entries(manifest.actions)
    .filter(([name]) => !isNeverTool(name))
    .map(([name, declared]) => {
      const toolClass = toolClassOf(declared);
      return {
        name,
        description: declared.description,
        readOnly: onlyReads(toolClass),
        class: toolClass,
        blocked: blocked.has(name),
      };
    });
};

/**
 * Each tool `connection` offers to choose for, without its choice: a
 * connector's as its list was last kept (none read here), by the rules on
 * a connection of its scope, and whether an admin blocked it on its
 * connector; a suite's as its connector (`manifestFor`) declares it.
 */
const choosableTools = async (
  env: Env,
  connection: Connection
): Promise<Omit<ConnectionToolChoice, "choice">[]> => {
  if (connection.serverKind === "native") {
    const found = await manifestFor(env, connection.server);
    return await nativeTools(env, connection, found?.manifest);
  }
  const [tools, blocked] = await Promise.all([
    keptTools(env.DB, connection.id),
    blockedToolsOf(env.DB, connection.server),
  ]);
  return tools.flatMap((tool) => {
    const toolClass = classByRules(tool, connection.scope);
    return toolClass === "never"
      ? []
      : [
          {
            name: tool.name,
            description: tool.description,
            readOnly: onlyReads(toolClass),
            class: toolClass,
            blocked: blocked.has(tool.name),
          },
        ];
  });
};

/**
 * Whether `person` sets the choices of `connection`'s tools: an admin for
 * a shared connection, Grasp's staff among them, its owner for a personal
 * one, which staff never own.
 */
const choosesFor = (
  person: ConnectionPerson,
  connection: Pick<Connection, "scope" | "ownerUserId">
): boolean =>
  connection.scope === "shared"
    ? isAdmin(person.role)
    : connection.ownerUserId === person.userId;

/**
 * What `person`, who doesn't set the choices of `connection`'s tools
 * (`choosesFor`), is told: someone else's personal connection is one that
 * doesn't exist (`connect.connection_not_found`), so nobody learns that
 * it does; a shared one is an admin's to set (`role.forbidden`). The
 * reason a refusal is recorded with.
 */
const notChosenBy = (
  connection: Pick<Connection, "scope">
): { error: Error; reason: string } =>
  connection.scope === "shared"
    ? { error: roleErrors.create("role.forbidden"), reason: "role.forbidden" }
    : {
        error: connectErrors.create("connect.connection_not_found"),
        reason: "connect.not_owner",
      };

/**
 * The connection to a connector or a native suite `connectionId` names,
 * not disconnected: `connect.connection_not_found` otherwise, saying
 * nothing of one of another kind.
 */
const choosableConnection = async (
  db: D1Database,
  connectionId: string
): Promise<Connection> => {
  const connection = await drizzle(db)
    .select()
    .from(connections)
    .where(eq(connections.id, connectionId))
    .get();
  if (
    connection === undefined ||
    connection.status === "disconnected" ||
    !choosesTools(connection)
  ) {
    throw connectErrors.create("connect.connection_not_found");
  }
  return connection;
};

/**
 * Each tool of a connection with its choice (`ConnectApi.connectionToolChoices`),
 * for whoever sets them (`choosesFor`): anyone else refused as
 * `notChosenBy` says.
 */
export const toolChoicesView = async (
  env: Env,
  request: unknown
): Promise<ConnectionToolChoice[]> => {
  const { person, connectionId } = connectionErrors.parse(
    "connection.invalid",
    connectionToolChoicesRequestSchema,
    request
  );
  const connection = await choosableConnection(env.DB, connectionId);
  if (!choosesFor(person, connection)) {
    throw notChosenBy(connection).error;
  }
  const [tools, chosen] = await Promise.all([
    choosableTools(env, connection),
    choicesOf(env.DB, [connection.id]),
  ]);
  const choices = chosen.get(connection.id) ?? {};
  return tools
    .map((tool) => ({
      ...tool,
      choice: Object.hasOwn(choices, tool.name)
        ? (choices[tool.name] ?? null)
        : null,
    }))
    .toSorted((a, b) => (a.name < b.name ? -1 : Number(a.name > b.name)));
};

/**
 * That `connection` is still as it was read: not disconnected, of the same
 * scope, owner and server. Guards a write of its choices.
 */
const connectionAsRead = (
  connection: Pick<Connection, "id" | "scope" | "ownerUserId" | "server">
) =>
  sql`EXISTS (SELECT 1 FROM ${connections} WHERE ${connections.id} = ${connection.id} AND ${connections.status} <> 'disconnected' AND ${connections.scope} = ${connection.scope} AND ${connections.ownerUserId} IS ${connection.ownerUserId} AND ${connections.server} = ${connection.server})`;

/**
 * That `connection`'s connector still names the server its tools are about
 * to be read for, as SQL: read now, before them, and guarding the write of
 * choices made with them. A release that moves a built-in to another
 * server (connector-providers.ts `prepareBuiltIn`) clears its connections'
 * tool lists and choices and changes the connector's `url`, `auth` or
 * `header` in one batch, but keeps the connections' `server`, the
 * connector's ID: without this, a write with the old server's tools,
 * landing after the move, would keep choices the move cleared, for tools
 * of the same name on the new server. A suite's tools come with the
 * release, which moves nothing; a client's connector's are read with
 * their guard (`toolsAsRead`).
 */
const serverAsRead = async (
  db: D1Database,
  connection: Pick<Connection, "serverKind" | "server">
): Promise<SQL> => {
  if (connection.serverKind !== "connector") {
    return sql`1`;
  }
  const row = await drizzle(db)
    .select({
      url: connectors.url,
      auth: connectors.auth,
      header: connectors.header,
    })
    .from(connectors)
    .where(eq(connectors.id, connection.server))
    .get();
  return row === undefined
    ? sql`0`
    : sql`EXISTS (SELECT 1 FROM ${connectors} WHERE ${connectors.id} = ${connection.server} AND ${connectors.url} = ${row.url} AND ${connectors.auth} = ${row.auth} AND ${connectors.header} IS ${row.header})`;
};

/**
 * Each tool `connection` offers to choose for (`choosableTools`), and
 * the guard that what they were read from is still as read
 * (`serverAsRead`), for a write of choices made with them. A client's
 * connector's tools are its live version's, read in one statement with
 * the connector's revision, which moves on with every approval and
 * withdrawal: a write lands only at that revision, so it names the very
 * version its tools came from, never one approved or withdrawn since,
 * even one live again by now (B, then A, then B), whose approval cleared
 * the choices of the tools it doesn't declare already.
 */
const toolsAsRead = async (
  env: Env,
  connection: Connection
): Promise<{ server: SQL; tools: Omit<ConnectionToolChoice, "choice">[] }> => {
  if (
    connection.serverKind === "native" &&
    clientConnectorIdSchema.safeParse(connection.server).success
  ) {
    const live = await liveClientManifest(env, connection.server);
    const read = live === undefined || "refused" in live ? undefined : live;
    const tools = await nativeTools(env, connection, read?.manifest);
    return {
      server:
        read === undefined
          ? sql`0`
          : sql`EXISTS (SELECT 1 FROM ${clientConnectors} WHERE ${clientConnectors.id} = ${connection.server} AND ${clientConnectors.revision} = ${read.revision})`,
      tools,
    };
  }
  // Before its tools: the server they are read for.
  const server = await serverAsRead(env.DB, connection);
  return { server, tools: await choosableTools(env, connection) };
};

/**
 * That no admin blocked `tool` over `connection` (`blockedOver`), as SQL:
 * guards a write that allows it, against a block at the same moment.
 */
const unblocked = (
  connection: Pick<Connection, "serverKind" | "server" | "provider">,
  tool: string | SQL
) =>
  connection.serverKind === "connector"
    ? sql`NOT EXISTS (SELECT 1 FROM ${connectorBlockedTools} WHERE ${connectorBlockedTools.connectorId} = ${connection.server} AND ${connectorBlockedTools.name} = ${tool})`
    : sql`NOT EXISTS (SELECT 1 FROM ${suiteBlockedTools} WHERE ${suiteBlockedTools.provider} = ${connection.provider} AND ${suiteBlockedTools.name} = ${tool})`;

/**
 * That `connection`'s list holds `tool` (a connector's, as kept at its
 * last read), as SQL: guards a write of its choice, against a read of
 * the list that drops it at the same moment. A suite's tools come with
 * the release, which checked them already.
 */
const listed = (
  connection: Pick<Connection, "id" | "serverKind">,
  tool: string | SQL
) =>
  connection.serverKind === "connector"
    ? sql`EXISTS (SELECT 1 FROM ${connectionTools} WHERE ${connectionTools.connectionId} = ${connection.id} AND ${connectionTools.name} = ${tool})`
    : sql`1`;

/**
 * The connection `connectionId`, for `person` to choose its tools'
 * choices: anyone but its admin or owner refused, and recorded as a
 * refused `connection.tool.chosen` with `detail`.
 */
const connectionToChoose = async (
  env: Env,
  person: ConnectionPerson,
  connectionId: string,
  detail: Record<string, string>
): Promise<Connection> => {
  const connection = await choosableConnection(env.DB, connectionId);
  if (!choosesFor(person, connection)) {
    const { error, reason } = notChosenBy(connection);
    await auditRefusal(
      env,
      person,
      "connection.tool.chosen",
      { ...detail, outcome: "refused", reason },
      connection.id
    );
    throw error;
  }
  return connection;
};

/**
 * Allows in chats, as Read, every tool of a connection that only reads,
 * that nobody chose for yet and no admin blocked, but those core leaves
 * out (`except`: a suite's tools whose class is off for everyone)
 * (`ConnectApi.allowReadTools`): what its admin or owner does in one go
 * after connecting, as every tool starts with no choice. A choice someone
 * made, Never included, stays, and so does one made, or a block, landing
 * as this runs: each tool is written only where its row is still missing,
 * it is still unblocked and its connection's list still holds it. One
 * event records how many it wrote, counted right after its one write in
 * the same transaction; none when it wrote none. How many it allowed, as
 * written.
 */
export const allowReadTools = async (
  env: Env,
  request: unknown
): Promise<{ allowed: number }> => {
  const { person, connectionId, except } = connectionErrors.parse(
    "connection.invalid",
    allowReadToolsSchema,
    request
  );
  const left = new Set(except);
  const connection = await connectionToChoose(env, person, connectionId, {
    choice: "read",
    bulk: "reads",
  });
  const [{ server, tools }, chosen] = await Promise.all([
    toolsAsRead(env, connection),
    choicesOf(env.DB, [connection.id]),
  ]);
  const choices = chosen.get(connection.id) ?? {};
  const names = tools
    .filter(
      ({ name, readOnly, blocked }) =>
        !left.has(name) && readOnly && !blocked && !Object.hasOwn(choices, name)
    )
    .map(({ name }) => name)
    .toSorted();
  if (names.length === 0) {
    return { allowed: 0 };
  }
  const db = drizzle(env.DB);
  const tool = sql`"candidate"."value"`;
  // One statement for every tool, so that the event right after it counts
  // exactly the rows it inserted (`changes()`), and no other.
  const write = db
    .insert(connectionToolChoices)
    .select(
      sql`SELECT ${connection.id}, ${tool}, 'read', ${person.userId}, ${Date.now()} FROM json_each(${JSON.stringify(names)}) AS "candidate" WHERE ${connectionAsRead(connection)} AND ${server} AND ${unblocked(connection, tool)} AND ${listed(connection, tool)}`
    )
    .onConflictDoNothing()
    .returning({ tool: connectionToolChoices.tool });
  const {
    written: [rows],
  } = await recordEventWith(
    env,
    [write],
    connectionEvent(person, "connection.tool.chosen", connection.id, {
      choice: "read",
      bulk: "reads",
      provider: connection.provider,
      outcome: "ok",
    }),
    {
      from: connections,
      where: sql`${connections.id} = ${connection.id} AND changes() > 0`,
      counted: { tools: sql`SELECT changes()` },
    }
  );
  return { allowed: Array.isArray(rows) ? rows.length : 0 };
};

/**
 * Each tool of the suite `provider` as this release declares it, but what
 * Grasp never runs: its description and class. None for a provider that
 * isn't one of the release's suites (`suiteRecord`).
 */
const suiteToolsOf = (
  provider: string
): {
  name: string;
  description: string;
  class: ConnectorToolView["class"];
}[] =>
  suiteRecord(provider) === undefined
    ? []
    : nativeConnectors()
        .filter(
          ({ manifest }) =>
            manifest.provider === provider && manifest.mcp === undefined
        )
        .flatMap(({ manifest }) =>
          Object.entries(manifest.actions).flatMap(([name, declared]) =>
            isNeverTool(name)
              ? []
              : [
                  {
                    name,
                    description: declared.description,
                    class: toolClassOf(declared),
                  },
                ]
          )
        );

/**
 * A suite's tools for an admin (`ConnectApi.suiteTools`): each its
 * release declares, with its class and whether it is blocked, by name.
 */
export const suiteTools = async (
  env: Env,
  request: unknown
): Promise<ConnectorToolView[]> => {
  const { person, provider } = connectionErrors.parse(
    "connection.invalid",
    suiteToolsRequestSchema,
    request
  );
  if (!isAdmin(person.role)) {
    throw roleErrors.create("role.forbidden");
  }
  const blocked = await suiteBlockedOf(env.DB, provider);
  return suiteToolsOf(provider)
    .map((tool) => ({ ...tool, blocked: blocked.has(tool.name) }))
    .toSorted((a, b) => (a.name < b.name ? -1 : Number(a.name > b.name)));
};

/**
 * Blocks of some tools, and lets others through again, at once: what its
 * event names, the table holding the blocked names (`table`, with `name`,
 * and `scope` for the rows of this connector or suite), the row its event
 * and writes stand on (`from`, with its own condition), the IDs of the
 * connections it covers (SQL), and the statements that block the names in
 * a JSON array given to them and let them through.
 */
interface ToolBlocks {
  detail: Record<string, string>;
  changes: readonly { tool: string; blocked: boolean }[];
  name: SQL;
  table: SQL;
  scope: SQL;
  from: GuardedChange["from"];
  where?: SQL;
  connectionIds: SQL;
  block: (names: string, recorded: SQL) => BatchItem<"sqlite">;
  letThrough: (names: string, recorded: SQL) => BatchItem<"sqlite">;
}

/**
 * Blocks some tools over every connection they cover, and lets others
 * through again, for an admin (`check` refuses what isn't there, once the
 * role is checked). A block clears each of those connections' choice of
 * the tool, counted in its event, so letting it through again leaves it
 * on Never until someone chooses it. The writes, the clearing and the one
 * event are one transaction, whatever the number of tools; the event says
 * how many tools were blocked and let through, and is recorded exactly
 * when that changes something.
 */
const blockTools = async (
  env: Env,
  person: ConnectionPerson,
  check: () => Promise<void> | void,
  {
    detail,
    changes,
    name,
    table,
    scope,
    from,
    where,
    connectionIds,
    block,
    letThrough: unblock,
  }: ToolBlocks
): Promise<void> => {
  const action = "connector.tool_blocks.changed";
  if (!isAdmin(person.role)) {
    await auditRefusal(env, person, action, {
      ...detail,
      outcome: "refused",
      reason: "role.forbidden",
      blocked: changes.filter(({ blocked }) => blocked).length,
      unblocked: changes.filter(({ blocked }) => !blocked).length,
    });
    throw roleErrors.create("role.forbidden");
  }
  await check();
  const db = drizzle(env.DB);
  // As JSON arrays, one parameter each however many tools there are.
  const toBlock = JSON.stringify(
    changes.filter(({ blocked }) => blocked).map(({ tool }) => tool)
  );
  const toLetThrough = JSON.stringify(
    changes.filter(({ blocked }) => !blocked).map(({ tool }) => tool)
  );
  const blockedNow = sql`SELECT ${name} FROM ${table} WHERE ${scope}`;
  // An owner can explicitly choose Never even while a block is in force.
  // Repeating that block must keep the choice, including in a mixed batch.
  const newNames = sql`SELECT value FROM json_each(${toBlock}) WHERE value NOT IN (${blockedNow})`;
  const newlyBlocked = sql`SELECT count(*) FROM (${newNames})`;
  const letThrough = sql`SELECT count(*) FROM ${table} WHERE ${scope} AND ${name} IN (SELECT value FROM json_each(${toLetThrough}))`;
  const choicesOfThem = sql`${connectionToolChoices.tool} IN (${newNames}) AND ${connectionToolChoices.connectionId} IN (${connectionIds})`;
  const changesSome = sql`((${newlyBlocked}) > 0 OR (${letThrough}) > 0)`;
  await recordEventIf(
    env,
    connectionEvent(person, action, undefined, { ...detail, outcome: "ok" }),
    {
      from,
      where:
        where === undefined ? changesSome : sql`${where} AND ${changesSome}`,
      counted: {
        blocked: newlyBlocked,
        unblocked: letThrough,
        choicesCleared: sql`SELECT count(*) FROM ${connectionToolChoices} WHERE ${choicesOfThem}`,
      },
    },
    (recorded) => [
      db.delete(connectionToolChoices).where(and(recorded, choicesOfThem)),
      unblock(toLetThrough, recorded),
      block(toBlock, recorded),
    ]
  );
};

/**
 * Blocks some of a connector's tools by name, and lets others through
 * again, at once (`ConnectApi.blockConnectorTools`), over every connection
 * to it (`blockTools`). Only a connector that is there.
 */
export const blockConnectorTools = async (
  env: Env,
  request: unknown
): Promise<void> => {
  const { person, connector, changes } = connectionErrors.parse(
    "connection.invalid",
    blockConnectorToolsSchema,
    request
  );
  const db = drizzle(env.DB);
  await blockTools(
    env,
    person,
    async () => {
      await requireConnector(env, connector);
    },
    {
      detail: { connector },
      changes,
      name: sql`${connectorBlockedTools.name}`,
      table: sql`${connectorBlockedTools}`,
      scope: sql`${connectorBlockedTools.connectorId} = ${connector}`,
      from: connectors,
      where: sql`${connectors.id} = ${connector}`,
      connectionIds: sql`SELECT ${connections.id} FROM ${connections} WHERE ${connections.serverKind} = 'connector' AND ${connections.server} = ${connector}`,
      block: (names, recorded) =>
        db
          .insert(connectorBlockedTools)
          .select(
            sql`SELECT ${connector}, value, ${person.userId}, ${Date.now()} FROM json_each(${names}) WHERE ${recorded}`
          )
          .onConflictDoNothing(),
      letThrough: (names, recorded) =>
        db
          .delete(connectorBlockedTools)
          .where(
            sql`${recorded} AND ${connectorBlockedTools.connectorId} = ${connector} AND ${connectorBlockedTools.name} IN (SELECT value FROM json_each(${names}))`
          ),
    }
  );
};

/**
 * Blocks some of a suite's tools by name, and lets others through again,
 * at once (`ConnectApi.blockSuiteTools`), over every connection to it, a
 * person's own too (`blockTools`): its owner can't allow a blocked one
 * then. Only tools the suite declares.
 */
export const blockSuiteTools = async (
  env: Env,
  request: unknown
): Promise<void> => {
  const { person, provider, changes } = connectionErrors.parse(
    "connection.invalid",
    blockSuiteToolsSchema,
    request
  );
  const db = drizzle(env.DB);
  await blockTools(
    env,
    person,
    () => {
      const declared = new Set(suiteToolsOf(provider).map(({ name }) => name));
      if (!changes.every(({ tool }) => declared.has(tool))) {
        throw connectErrors.create("connect.action_not_found");
      }
    },
    {
      detail: { provider },
      changes,
      name: sql`${suiteBlockedTools.name}`,
      table: sql`${suiteBlockedTools}`,
      scope: sql`${suiteBlockedTools.provider} = ${provider}`,
      from: oneRow,
      connectionIds: sql`SELECT ${connections.id} FROM ${connections} WHERE ${connections.serverKind} = 'native' AND ${connections.provider} = ${provider}`,
      block: (names, recorded) =>
        db
          .insert(suiteBlockedTools)
          .select(
            sql`SELECT ${provider}, value, ${person.userId}, ${Date.now()} FROM json_each(${names}) WHERE ${recorded}`
          )
          .onConflictDoNothing(),
      letThrough: (names, recorded) =>
        db
          .delete(suiteBlockedTools)
          .where(
            sql`${recorded} AND ${suiteBlockedTools.provider} = ${provider} AND ${suiteBlockedTools.name} IN (SELECT value FROM json_each(${names}))`
          ),
    }
  );
};

/**
 * Why `choice` of `tool` can't be set on `connection`, of its `tools`,
 * where core found the class carrying its right off (`classOff`); nothing
 * where it can. Read only for a tool that only reads now; Read or Write
 * never for a tool Grasp never runs, or one an admin blocked on its
 * connector, which is their last word over every connection to it; no
 * choice for a tool its connection no longer lists, which the page read
 * before its list changed (`connection.tools_changed`).
 */
const choiceRefusal = (
  connection: Pick<Connection, "scope">,
  tools: readonly Omit<ConnectionToolChoice, "choice">[],
  { tool, choice }: { tool: string; choice: ToolChoice },
  classOff: CompanyToolClass | undefined
): CodedError | undefined => {
  if (choice !== "never" && classOff !== undefined) {
    return connectionErrors.create("connection.tool_class_off", {
      toolClass: classOff,
    });
  }
  const found = tools.find(({ name }) => name === tool);
  if (choice !== "never" && isNeverTool(tool)) {
    return connectErrors.create("connect.never");
  }
  if (choice !== "never" && found?.blocked === true) {
    return connectErrors.create("connect.tool_blocked");
  }
  if (found === undefined) {
    return connectionErrors.create("connection.tools_changed");
  }
  if (choice === "read" && !found.readOnly) {
    return connectionErrors.create("connection.tool_not_read_only");
  }
  // A person's own connection is used with no grant only to read, signed
  // read-only (core's ungranted-reads.ts): a read held as a change there
  // would be refused at every call, so a read of theirs is Read or Never.
  if (choice === "write" && found.readOnly && connection.scope === "personal") {
    return connectionErrors.create("connection.tool_only_reads");
  }
  return undefined;
};

/**
 * Refuses a change of choices with `refusal`, recorded as one refused
 * `connection.tool.chosen` for the whole change, as its role's refusal is
 * (`connectionToChoose`): an attempt to allow what an admin blocked, or
 * what a tool can't take, is seen in the audit log too.
 */
const refuseChoices = async (
  env: Env,
  person: ConnectionPerson,
  connection: Pick<Connection, "id" | "provider">,
  detail: Record<string, string>,
  refusal: CodedError
): Promise<never> => {
  await auditRefusal(
    env,
    person,
    "connection.tool.chosen",
    {
      ...detail,
      provider: connection.provider,
      outcome: "refused",
      reason: refusal.code,
    },
    connection.id
  );
  throw refusal;
};

/**
 * Sets what some tools of a connection may do in chats, all or none
 * (`ConnectApi.setToolChoices`): one tool's choice, or a group's from the
 * app's page. For its admin or owner (`choosesFor`), and each choice one
 * the tool can take (`choiceRefusal`), or none is written, and the
 * refusal is recorded once. The connection as it was read, every tool
 * still on its list, and every tool allowed still unblocked, guard the
 * one statement that writes them all; one event, recorded exactly when it
 * changed a choice, says how many it changed.
 */
export const setToolChoices = async (
  env: Env,
  request: unknown
): Promise<void> => {
  const {
    person,
    connectionId,
    choices,
    classOff = {},
  } = connectionErrors.parse(
    "connection.invalid",
    setToolChoicesSchema,
    request
  );
  const [first] = choices;
  const same = choices.every(({ choice }) => choice === first?.choice);
  // One tool's choice names it; several say their choice, or that they
  // differ, and the event counts them.
  const detail: Record<string, string> =
    choices.length === 1 && first !== undefined
      ? { tool: first.tool, choice: first.choice }
      : { choice: same && first !== undefined ? first.choice : "mixed" };
  const connection = await connectionToChoose(
    env,
    person,
    connectionId,
    detail
  );
  const { server, tools } = await toolsAsRead(env, connection);
  const refusal = choices
    .map((each) =>
      choiceRefusal(
        connection,
        tools,
        each,
        Object.hasOwn(classOff, each.tool) ? classOff[each.tool] : undefined
      )
    )
    .find((each) => each !== undefined);
  if (refusal !== undefined) {
    await refuseChoices(env, person, connection, detail, refusal);
  }
  const allowed = choices
    .filter(({ choice }) => choice !== "never")
    .map(({ tool }) => tool);
  const guard = sql`${connectionAsRead(connection)} AND ${server} AND NOT EXISTS (SELECT 1 FROM json_each(${JSON.stringify(allowed)}) AS "allowed" WHERE NOT ${unblocked(connection, sql`"allowed"."value"`)}) AND NOT EXISTS (SELECT 1 FROM json_each(${JSON.stringify(choices.map(({ tool }) => tool))}) AS "asked" WHERE NOT ${listed(connection, sql`"asked"."value"`)})`;
  const chosen = sql`"chosen"`;
  const chosenAt = Date.now();
  // One statement for every tool, so that the event right after it counts
  // exactly the rows it changed (`changes()`), and no other.
  const write = drizzle(env.DB)
    .insert(connectionToolChoices)
    .select(
      sql`SELECT ${connection.id}, json_extract(${chosen}."value", '$.tool'), json_extract(${chosen}."value", '$.choice'), ${person.userId}, ${chosenAt} FROM json_each(${JSON.stringify(choices)}) AS ${chosen} WHERE ${guard}`
    )
    .onConflictDoUpdate({
      target: [connectionToolChoices.connectionId, connectionToolChoices.tool],
      set: {
        choice: sql`excluded."choice"`,
        chosenBy: sql`excluded."chosen_by"`,
        chosenAt: sql`excluded."chosen_at"`,
      },
      setWhere: sql`${connectionToolChoices.choice} IS NOT excluded."choice"`,
    });
  const { recorded } = await recordEventWith(
    env,
    [write],
    connectionEvent(person, "connection.tool.chosen", connection.id, {
      ...detail,
      provider: connection.provider,
      outcome: "ok",
    }),
    {
      from: connections,
      where: sql`${connections.id} = ${connection.id} AND changes() > 0`,
      counted: { tools: sql`SELECT changes()` },
    }
  );
  if (recorded) {
    return;
  }
  // Nothing recorded: every choice was already so, or the guard no longer
  // held (the connection changed, an admin blocked a tool, or its list
  // dropped one meanwhile), which must not pass for done.
  const storedChoices = await choicesOf(env.DB, [connection.id]);
  const stored = storedChoices.get(connection.id);
  if (
    choices.some(
      ({ tool, choice }) =>
        stored === undefined ||
        !Object.hasOwn(stored, tool) ||
        stored[tool] !== choice
    )
  ) {
    await refuseChoices(
      env,
      person,
      connection,
      detail,
      connectionErrors.create("connection.tools_changed")
    );
  }
};
