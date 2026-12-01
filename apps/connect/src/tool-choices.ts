import { classByRules, isNeverTool } from "@grasp-os/runtime/connector";
import type { CapabilityClaims } from "@grasp-os/shared/capability";
import {
  connectErrors,
  connectionErrors,
  connectionOwnersSchema,
  connectionToolChoicesRequestSchema,
  setToolChoiceSchema,
  toolChoiceSchema,
  toolClassOf,
} from "@grasp-os/shared/connect";
import type {
  ConnectionPerson,
  ConnectionToolChoice,
  ToolChoice,
} from "@grasp-os/shared/connect";
import { isAdmin, roleErrors } from "@grasp-os/shared/roles";
import { and, eq, inArray, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { recordEventIf } from "./audit.ts";
import { nativeConnector } from "./bundled-connectors.ts";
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

/**
 * The stored choices of the connections to connectors and native suites
 * `request` names (`ConnectApi.toolChoices`), by connection, then tool.
 */
export const toolChoicesFor = async (
  env: Env,
  request: unknown
): Promise<Record<string, Record<string, ToolChoice>>> => {
  const ids = connectErrors.parse(
    "connect.invalid",
    connectionOwnersSchema,
    request
  );
  if (ids.length === 0) {
    return {};
  }
  const rows = await drizzle(env.DB)
    .select({ id: connections.id, serverKind: connections.serverKind })
    .from(connections)
    .where(inArray(connections.id, ids));
  const chosen = await choicesOf(
    env.DB,
    rows.filter(choosesTools).map(({ id }) => id)
  );
  return Object.fromEntries(
    rows.filter(choosesTools).map(({ id }) => [id, chosen.get(id) ?? {}])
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
    return Object.entries(connector.manifest.actions)
      .filter(([name]) => !isNeverTool(name))
      .map(([name, declared]) => ({
        name,
        description: declared.description,
        readOnly: declared.readOnly,
        class: toolClassOf(declared),
        blocked: false,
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
  const { person, connectionId, tool, choice } = connectionErrors.parse(
    "connection.invalid",
    setToolChoiceSchema,
    request
  );
  const detail = { tool, choice };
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
  const db = drizzle(env.DB);
  const asRead = sql`EXISTS (SELECT 1 FROM ${connections} WHERE ${connections.id} = ${connection.id} AND ${connections.status} <> 'disconnected' AND ${connections.scope} = ${connection.scope} AND ${connections.ownerUserId} IS ${connection.ownerUserId} AND ${connections.server} = ${connection.server})`;
  const guard =
    choice === "never" || connection.serverKind !== "connector"
      ? asRead
      : sql`${asRead} AND NOT EXISTS (SELECT 1 FROM ${connectorBlockedTools} WHERE ${connectorBlockedTools.connectorId} = ${connection.server} AND ${connectorBlockedTools.name} = ${tool})`;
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
