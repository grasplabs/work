import { classByRules, isNeverTool } from "@grasp-os/runtime/connector";
import type { CapabilityClaims } from "@grasp-os/shared/capability";
import {
  connectErrors,
  connectionErrors,
  connectionOwnersSchema,
  allowReadToolsSchema,
  blockSuiteToolSchema,
  connectionToolChoicesRequestSchema,
  setToolChoiceSchema,
  suiteToolsRequestSchema,
  toolChoiceSchema,
  toolClassOf,
} from "@grasp-os/shared/connect";
import type {
  ConnectionPerson,
  ConnectionToolChoice,
  ConnectorToolView,
  ToolChoice,
} from "@grasp-os/shared/connect";
import { isAdmin, roleErrors } from "@grasp-os/shared/roles";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { oneRow, recordEventAfter, recordEventIf } from "./audit.ts";
import {
  nativeConnector,
  nativeConnectors,
  suiteRecord,
} from "./bundled-connectors.ts";
import {
  auditRefusal,
  connectionEvent,
  refuseStaff,
} from "./connection-audit.ts";
import type { Connection } from "./connections.ts";
import {
  connections,
  connectionToolChoices,
  connectorBlockedTools,
  suiteBlockedTools,
} from "./db/schema.ts";
import { blockedToolsOf, keptTools } from "./mcp-connectors.ts";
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
// personal one, sets a choice; Grasp staff set one; a change leaves no
// trace. Core asks the same choice before it signs a call
// (tool-classes.ts), and connect asks it again at every call, so a choice
// changed between the two is held to the one stored now.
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
  const [chosen, blocked] = await Promise.all([
    choicesOf(
      env.DB,
      chosenRows.map(({ id }) => id)
    ),
    Promise.all(chosenRows.map(async (row) => await blockedOver(env.DB, row))),
  ]);
  return Object.fromEntries(
    chosenRows.map(({ id }, index) => {
      const over = blocked[index] ?? new Set<string>();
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
 * `tool` as its choice lets it run (`requireChosen`): a Read only while
 * the tool only reads now (`connect.tool_not_read_only` otherwise); a
 * Write as a change, whatever the tool says of itself, so a call of it
 * the person is there for waits for them; as it is without a choice.
 */
export const asChosen = (
  tool: McpTool,
  choice: Exclude<ToolChoice, "never"> | undefined
): McpTool => {
  if (choice === "read" && !tool.readOnly) {
    throw connectErrors.create("connect.tool_not_read_only");
  }
  return choice === "write" ? { ...tool, readOnly: false } : tool;
};

/**
 * Each tool `connection` offers to choose for, without its choice: a
 * connector's as its list was last kept (none read here), by the rules on
 * a connection of its scope, and whether an admin blocked it on its
 * connector; a suite's as this release's connector declares it.
 */
const choosableTools = async (
  env: Env,
  connection: Connection
): Promise<Omit<ConnectionToolChoice, "choice">[]> => {
  if (connection.serverKind === "native") {
    const connector = nativeConnector(connection.server);
    if (connector?.manifest.provider !== connection.provider) {
      throw connectErrors.create("connect.server_unavailable");
    }
    const blocked = await suiteBlockedOf(env.DB, connection.provider);
    return Object.entries(connector.manifest.actions)
      .filter(([name]) => !isNeverTool(name))
      .map(([name, declared]) => ({
        name,
        description: declared.description,
        readOnly: declared.readOnly,
        class: toolClassOf(declared),
        blocked: blocked.has(name),
      }));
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
            readOnly:
              toolClass === "read-own" ||
              toolClass === "read-company" ||
              toolClass === "read-others",
            class: toolClass,
            blocked: blocked.has(tool.name),
          },
        ];
  });
};

/**
 * Whether `person` sets the choices of `connection`'s tools: an admin for
 * a shared connection, its owner for a personal one. Grasp staff never
 * do (`refuseStaff`).
 */
const choosesFor = (
  person: ConnectionPerson,
  connection: Pick<Connection, "scope" | "ownerUserId">
): boolean =>
  connection.scope === "shared"
    ? isAdmin(person.role)
    : connection.ownerUserId === person.userId;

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
 * for whoever sets them (`choosesFor`): `role.forbidden` for anyone else.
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
  // Grasp staff choose nothing, so they read nothing of it either.
  if (person.staff) {
    throw connectionErrors.create("connection.staff_not_allowed");
  }
  const connection = await choosableConnection(env.DB, connectionId);
  if (!choosesFor(person, connection)) {
    throw roleErrors.create("role.forbidden");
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
 * Writing `choice` of `tool` on `connectionId` as `chosenBy` chose it, as
 * long as `guard` holds: a new row, or the stored one changed to it. A
 * one-time writer that must leave every choice someone made would insert
 * with `onConflictDoNothing` instead.
 */
const choiceWrite = (
  db: ReturnType<typeof drizzle>,
  {
    connectionId,
    tool,
    choice,
    chosenBy,
  }: {
    connectionId: string;
    tool: string;
    choice: ToolChoice;
    chosenBy: string;
  },
  guard: ReturnType<typeof sql>
) => {
  const chosenAt = Date.now();
  return db
    .insert(connectionToolChoices)
    .select(
      sql`SELECT ${connectionId}, ${tool}, ${choice}, ${chosenBy}, ${chosenAt} WHERE ${guard}`
    )
    .onConflictDoUpdate({
      target: [connectionToolChoices.connectionId, connectionToolChoices.tool],
      set: { choice, chosenBy, chosenAt: new Date(chosenAt) },
      setWhere: sql`${connectionToolChoices.choice} IS NOT ${choice}`,
    });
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
 * The connection `connectionId`, for `person` to choose its tools'
 * choices: staff and anyone but its admin or owner refused, and recorded
 * as a refused `connection.tool.chosen` with `detail`.
 */
const connectionToChoose = async (
  env: Env,
  person: ConnectionPerson,
  connectionId: string,
  detail: Record<string, string>
): Promise<Connection> => {
  await refuseStaff(env, person, detail, "connection.tool.chosen");
  const connection = await choosableConnection(env.DB, connectionId);
  if (!choosesFor(person, connection)) {
    await auditRefusal(
      env,
      person,
      "connection.tool.chosen",
      { ...detail, outcome: "refused", reason: "role.forbidden" },
      connection.id
    );
    throw roleErrors.create("role.forbidden");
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
 * as this runs: each tool is written only where its row is still missing
 * and it is still unblocked. One event records how many it wrote, counted
 * right after its one write in the same transaction; none when it wrote
 * none. How many it allowed, as written.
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
  const [tools, chosen] = await Promise.all([
    choosableTools(env, connection),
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
      sql`SELECT ${connection.id}, ${tool}, 'read', ${person.userId}, ${Date.now()} FROM json_each(${JSON.stringify(names)}) AS "candidate" WHERE ${connectionAsRead(connection)} AND ${unblocked(connection, tool)}`
    )
    .onConflictDoNothing()
    .returning({ tool: connectionToolChoices.tool });
  const {
    written: [rows],
  } = await recordEventAfter(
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
 * The choices of `tool` on the connections `ids` (SQL selecting their
 * IDs), as SQL: what a block clears, so that letting the tool through
 * again leaves it on Never until someone chooses it anew, rather than
 * bringing back a choice made before the block.
 */
export const choicesOfTool = (ids: SQL, tool: string): SQL =>
  sql`${connectionToolChoices.tool} = ${tool} AND ${connectionToolChoices.connectionId} IN (${ids})`;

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
  // Grasp staff block nothing, so they read nothing of it either, as with
  // a connection's choices.
  if (person.staff) {
    throw connectionErrors.create("connection.staff_not_allowed");
  }
  if (!isAdmin(person.role)) {
    throw roleErrors.create("role.forbidden");
  }
  const blocked = await suiteBlockedOf(env.DB, provider);
  return suiteToolsOf(provider)
    .map((tool) => ({ ...tool, blocked: blocked.has(tool.name) }))
    .toSorted((a, b) => (a.name < b.name ? -1 : Number(a.name > b.name)));
};

/**
 * Blocks one of a suite's tools by name over every connection to it, or
 * lets it through again (`ConnectApi.blockSuiteTool`), for an admin who
 * isn't staff: a personal connection's owner can't allow it then. A
 * block clears every connection's choice of it (`choicesOfTool`), counted
 * in its event, so letting it through again leaves it on Never until
 * someone chooses it. Only a tool the suite declares. Its event is
 * recorded exactly when it changes something.
 */
export const blockSuiteTool = async (
  env: Env,
  request: unknown
): Promise<void> => {
  const { person, provider, tool, blocked } = connectionErrors.parse(
    "connection.invalid",
    blockSuiteToolSchema,
    request
  );
  const action = blocked
    ? "connector.tool.blocked"
    : "connector.tool.unblocked";
  const detail = { provider, tool };
  await refuseStaff(env, person, detail, action);
  if (!isAdmin(person.role)) {
    await auditRefusal(env, person, action, {
      ...detail,
      outcome: "refused",
      reason: "role.forbidden",
    });
    throw roleErrors.create("role.forbidden");
  }
  if (!suiteToolsOf(provider).some(({ name }) => name === tool)) {
    throw connectErrors.create("connect.action_not_found");
  }
  const db = drizzle(env.DB);
  const isBlocked = sql`EXISTS (SELECT 1 FROM ${suiteBlockedTools} WHERE ${suiteBlockedTools.provider} = ${provider} AND ${suiteBlockedTools.name} = ${tool})`;
  const choicesOfIt = choicesOfTool(
    sql`SELECT ${connections.id} FROM ${connections} WHERE ${connections.serverKind} = 'native' AND ${connections.provider} = ${provider}`,
    tool
  );
  await recordEventIf(
    env,
    connectionEvent(person, action, undefined, { ...detail, outcome: "ok" }),
    {
      from: oneRow,
      where: blocked ? sql`NOT ${isBlocked}` : isBlocked,
      ...(blocked
        ? {
            counted: {
              choicesCleared: sql`SELECT count(*) FROM ${connectionToolChoices} WHERE ${choicesOfIt}`,
            },
          }
        : {}),
    },
    [
      ...(blocked ? [db.delete(connectionToolChoices).where(choicesOfIt)] : []),
      blocked
        ? db
            .insert(suiteBlockedTools)
            .values({
              provider,
              name: tool,
              blockedBy: person.userId,
              blockedAt: new Date(),
            })
            .onConflictDoNothing()
        : db
            .delete(suiteBlockedTools)
            .where(
              and(
                eq(suiteBlockedTools.provider, provider),
                eq(suiteBlockedTools.name, tool)
              )
            ),
    ]
  );
};

/**
 * Sets what one tool of a connection may do in chats
 * (`ConnectApi.setToolChoice`), for its admin or owner (`choosesFor`),
 * never Grasp staff. Read only for a tool that only reads now; Read or
 * Write never for a tool Grasp never runs, or one an admin blocked on its
 * connector, which is their last word over every connection to it. The
 * connection as it was read, and for Read or Write the tool unblocked,
 * guard the write in its own statement; its event is recorded exactly
 * when the choice changes.
 */
export const setToolChoice = async (
  env: Env,
  request: unknown
): Promise<void> => {
  const { person, connectionId, tool, choice, classOff } =
    connectionErrors.parse("connection.invalid", setToolChoiceSchema, request);
  const detail = { tool, choice };
  const connection = await connectionToChoose(
    env,
    person,
    connectionId,
    detail
  );
  // Only once who may set it is checked (and a refusal recorded): a suite
  // tool whose class core found off for everyone, whose right Grasp
  // doesn't ask for.
  if (choice !== "never" && classOff !== undefined) {
    throw connectionErrors.create("connection.tool_class_off", {
      toolClass: classOff,
    });
  }
  const tools = await choosableTools(env, connection);
  const listed = tools.find(({ name }) => name === tool);
  if (choice !== "never") {
    if (isNeverTool(tool)) {
      throw connectErrors.create("connect.never");
    }
    if (listed?.blocked === true) {
      throw connectErrors.create("connect.tool_blocked");
    }
  }
  if (listed === undefined) {
    throw connectErrors.create("connect.action_not_found");
  }
  if (choice === "read" && !listed.readOnly) {
    throw connectionErrors.create("connection.tool_not_read_only");
  }
  // A person's own connection is used with no grant only to read, signed
  // read-only (core's ungranted-reads.ts): a read held as a change there
  // would be refused at every call, so a read of theirs is Read or Never.
  if (
    choice === "write" &&
    listed.readOnly &&
    connection.scope === "personal"
  ) {
    throw connectionErrors.create("connection.tool_only_reads");
  }
  const db = drizzle(env.DB);
  const guard =
    choice === "never"
      ? connectionAsRead(connection)
      : sql`${connectionAsRead(connection)} AND ${unblocked(connection, tool)}`;
  const recorded = await recordEventIf(
    env,
    connectionEvent(person, "connection.tool.chosen", connection.id, {
      ...detail,
      provider: connection.provider,
      outcome: "ok",
    }),
    {
      from: connections,
      where: sql`${connections.id} = ${connection.id} AND ${guard} AND NOT EXISTS (SELECT 1 FROM ${connectionToolChoices} WHERE ${connectionToolChoices.connectionId} = ${connection.id} AND ${connectionToolChoices.tool} = ${tool} AND ${connectionToolChoices.choice} = ${choice})`,
    },
    [
      choiceWrite(
        db,
        { connectionId: connection.id, tool, choice, chosenBy: person.userId },
        guard
      ),
    ]
  );
  // Nothing recorded: the choice was already this, or the guard no longer
  // held (the connection changed, or an admin blocked the tool meanwhile),
  // which must not pass for done.
  if (!recorded && (await choiceOf(env.DB, connection.id, tool)) !== choice) {
    throw connectionErrors.create("connection.tools_changed");
  }
};
