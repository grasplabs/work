import {
  classByRules,
  isNeverTool,
  isPaid,
  neverIn,
} from "@grasp-os/runtime/connector";
import type { ConnectorManifest } from "@grasp-os/runtime/connector";
import type { CapabilityClaims } from "@grasp-os/shared/capability";
import type { CompanyToolClass } from "@grasp-os/shared/company-tool-classes";
import { connectErrors } from "@grasp-os/shared/connect";
import type { ConnectionPerson } from "@grasp-os/shared/connection-person";
import {
  connectionOwnersSchema,
  withdrawStartedReadsSchema,
} from "@grasp-os/shared/connections";
import { connectionErrors } from "@grasp-os/shared/connections-api";
import {
  allowReadToolsSchema,
  blockConnectorToolsSchema,
  blockSuiteToolsSchema,
  connectionToolChoicesRequestSchema,
  setToolChoicesSchema,
  suiteToolsRequestSchema,
  toolChoiceSchema,
} from "@grasp-os/shared/connector-tools";
import type {
  ConnectionToolChoice,
  ConnectionToolChoices,
  ConnectorTools,
  ConnectorToolView,
  StandingToolChoice,
  ToolChoice,
  ToolListState,
} from "@grasp-os/shared/connector-tools";
import { clientConnectorIdSchema } from "@grasp-os/shared/connectors";
import type { CodedError } from "@grasp-os/shared/errors";
import { isAdmin, roleErrors } from "@grasp-os/shared/roles";
import {
  mailboxOf,
  switchedClassOf,
  toolClassOf,
} from "@grasp-os/shared/tool-classes";
import type { ToolClass } from "@grasp-os/shared/tool-classes";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { drizzle } from "drizzle-orm/d1";
import type { DrizzleD1Database } from "drizzle-orm/d1";

import { oneRow, recordEventWith, recordEventIf } from "../audit.ts";
import type { GuardedChange } from "../audit.ts";
import {
  releaseManifests,
  suiteRecord,
} from "../connectors/bundled-connectors.ts";
import { liveClientManifest } from "../connectors/client-connectors.ts";
import {
  auditRefusal,
  connectionEvent,
} from "../connectors/connection-audit.ts";
import type { Connection } from "../connectors/connections.ts";
import { manifestFor, manifestsFor } from "../connectors/connector-lookup.ts";
import type { Manifests } from "../connectors/connector-lookup.ts";
import {
  clientConnectors,
  connections,
  connectionToolChoices,
  connectionTools,
  connectorBlockedTools,
  connectors,
  suiteBlockedTools,
} from "../db/schema.ts";
import {
  connectorBlocksRead,
  readKeptList,
  loadList,
  requireConnector,
} from "../mcp/mcp-connectors.ts";
import type { McpTool } from "../mcp/mcp.ts";
import { isPaidConnectorTool } from "../mcp/server-providers.ts";

// What each tool of a connection to a connector (one made from a URL, or a
// vendor's MCP built-in) or to a native suite (Google Workspace, Microsoft
// 365) may do when the chat's agent calls it (GRA-2383): the second of its
// two gates, after the connection's audience, which core checks. An admin
// sets it for a shared connection, its owner for a personal one: Never,
// Read (a tool that only reads) or Write (a change, held for its person).
//
// What a connection starts with: a new connection to a native suite or
// app, or a client's connector, whose tools its manifest declares, starts
// Read only: connecting allows as Read each tool that only reads, but a
// suite's whose class is off for everyone, in the batch that stores it
// (`readsAllowedAtFirst`); a connection to a connector, whose list is read
// only once it is stored, starts with none. Nothing else writes a choice
// by itself: signing in again, reconnecting, renewing in place and a new
// key keep the choices as they are, and a tool a later release or list
// adds, or a class turned on later, starts with none.
//
// The ways it can fail, which the tests start from: a tool runs that
// nobody allowed and connecting didn't start allowed (a tool without a
// row is refused, and no migration chose any). What connecting starts
// allowed, case by case:
//
// - A server's claim that a tool only reads: none is taken. A suite's or
//   client connector's tool reads only as its manifest declares it, by
//   the class rules (`toolClassOf`), which the build checks against its
//   routes (a read-only tool whose path changes or delivers is refused),
//   and connect's egress holds each call to the routes it declares; a
//   connector's tools, which its server lists, start with nothing.
// - A tool that changes later (a release, a new version): its Read is
//   checked against the tool as declared now at every call (`asChosen`),
//   and core checks its live class before it signs the call.
// - A prompt in content a read brings back: a change it asks for is
//   still held for its person, as every Write is. Content others wrote
//   (mail, shared files) now reaches the model without a press: accepted,
//   as the reason to connect.
// - Other people's content in a suite: the class switches still gate it. A
//   read of the company's things or of others' conversations
//   (`read-company`, `read-others`) starts allowed only while its class is
//   on for anyone, and core refuses it while it is off. A mail tool whose
//   resource is its mailbox counts as in its person's own mailbox
//   (`switchedClassOf`). The switches say what Grasp asks the suites for,
//   so they hold no other app's or client's connector's reads: whoever
//   connects one gives its key, and its audience opens it.
// - A class switched while connecting: core sends the classes on before
//   connect makes its outside calls, and reads the settings again once
//   connect stored the connection; the Reads of a class changed in
//   between are taken back (`withdrawStartedReads`, as the system, with
//   its own counted event), so a class off as the Reads were written
//   allows nothing once it is on again. Should taking them back fail,
//   the person is told connecting failed, and the Reads stay: accepted,
//   as the window is a few outside calls long.
// - A shared connection: its audience starts at nobody (core), so the
//   admin's choice of who may use it is what opens its reads.
// - A block landing as connecting writes: the write's guard
//   (`unblocked`) is in the same statement, so the block stands. A flow
//   that no longer stands, or an owner whose erasure began, stores no
//   connection, choice or event: they are one batch with its row.
// - Workflows and Apps: unaffected, their calls go by their grants.
// - Connections made before: untouched, nothing is written for them.
//
// And: a Read runs a tool that changes something, because it was chosen
// when the tool only read, or its server or release says otherwise now;
// a tool an admin blocked on its connector runs because its connection's
// owner chose it;
// someone other than the admin of a shared connection, or the owner of a
// personal one, sets a choice; a choice outlives its tool, kept for a tool
// its server lists again by that name, which may be another tool: every
// read of its connection's list that is kept, changed or not, clears each
// choice of a tool it doesn't hold, or the list kept until then didn't
// (but one emptied by signing in again, which keeps choices by name: one
// left from before this rule whose tool the first read after lists again
// stays, held as any Write or checked as any Read is at every call), in
// the batch that keeps the list
// and counted in its one `connector.tools.changed` (mcp/mcp-connectors.ts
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
// the approval's transaction (connectors/client-connectors.ts `choicesNotIn`),
// and a write of choices made with one version's tools is refused once the
// connector's revision moved on from the one read with them (`toolsAsRead`):
// another version, or none, made live since, even one live again.
//
// A paid tool spends the company's money on each call, as its connector
// declares (`paid` on the tool, or the server's `mcp.paid`: runtime's
// `isPaid`), and asks first every time, though it may only read. The ways
// one can run with nobody asked:
//
// - Set to Read: refused, for it alone or with others
//   (`connection.tool_paid`, `choiceRefusal`). It is Never, or Write, which
//   leaves it a read and holds each call (`asChosen`, call.ts
//   `asksFirst`), on a person's own connection too.
// - One press of "Allow the tools that only read": leaves it out
//   (`allowReadTools`).
// - The Reads a new connection starts with: leave it out
//   (`readsOfClasses`).
// - A Read from before its connector declared it paid: kept as stored, and
//   refused at the next call, by core before it signs (`toolChoicesFor`
//   answers `paid`) and here at every call (`asChosen`,
//   `connect.tool_paid`), never run and never turned into a Write.
// - A Read written as the version that declares it paid goes live: the
//   write's guard refuses it once the connector moved on (`toolsAsRead`,
//   `readsAllowedAtFirst`); and should one be stored, the call's check is
//   against the version live then.
// - A tool its vendor renames, or adds: paid. A connector on its vendor's
//   server never names its paid tools, only those that cost nothing
//   (`mcp.paid`, `true` or `except`), so a name it doesn't know asks first
//   until a release says it is free. A free tool the vendor starts to bill
//   for stays free until a release drops its name: the connector's word.
// - An event or a sync, which polls with nobody there: no manifest is
//   accepted whose event is carried by a paid tool (manifest.ts).
// - The person's own Home, where nothing is held and no word says what a
//   press costs: refused, for a lookup and for what they press alike
//   (call.ts `requireAllowedEffect`), whether the tool is set to Write or,
//   a suite's, nobody chose for it (which runs a tool there,
//   `requireAllowed`). Core offers none there either
//   (`ConnectionOwner.paidTools`, home/calls.ts).
// - An agent's call core signed as a workflow run's, which no person is
//   there for and so nothing holds: refused (call.ts
//   `requireAllowedEffect`), as any of an agent's is that isn't held or
//   the held one its person confirmed.
// - A server added by its URL: declares nothing, so none of its tools is
//   paid, and no admin can mark one. Should a release later serve that same
//   server as a built-in that declares its tools paid, a connection made by
//   the URL stays one of the connector without the declaration, until its
//   people connect through the built-in.
// - Apps and workflows: not held, as their calls go by their grants.

/** The stored choices of `ids`' tools, for `choicesIn`. */
const choicesRead = (db: DrizzleD1Database, ids: readonly string[]) =>
  db
    .select({
      connectionId: connectionToolChoices.connectionId,
      tool: connectionToolChoices.tool,
      choice: connectionToolChoices.choice,
    })
    .from(connectionToolChoices)
    .where(inArray(connectionToolChoices.connectionId, [...ids]));

/**
 * The choices `rows` hold, by connection, then tool, each as an own
 * property whatever the tool's name; a choice that isn't one is left out,
 * so it refuses as none does.
 */
const choicesIn = (
  rows: Awaited<ReturnType<typeof choicesRead>>
): Map<string, Record<string, ToolChoice>> => {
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

/** The stored choices of `connectionId`'s tools (`choicesIn`). */
const choicesOf = async (
  db: D1Database,
  connectionId: string
): Promise<Map<string, Record<string, ToolChoice>>> =>
  choicesIn(await choicesRead(drizzle(db), [connectionId]));

/** A read of the names of the tools an admin blocked on the suite `provider`. */
const suiteBlocksRead = (db: DrizzleD1Database, provider: string) =>
  db
    .select({ name: suiteBlockedTools.name })
    .from(suiteBlockedTools)
    .where(eq(suiteBlockedTools.provider, provider));

/** The names of the tools an admin blocked on the suite `provider`. */
export const suiteBlockedOf = async (
  db: D1Database,
  provider: string
): Promise<Set<string>> => {
  const rows = await suiteBlocksRead(drizzle(db), provider);
  return new Set(rows.map(({ name }) => name));
};

/**
 * `choices` of `connection`'s tools with `paid` in place of each Read of
 * one its connector declares paid now (`isPaid`): chosen before it was.
 * Only a connection with a Read has its manifest looked up.
 */
const withoutPaidReads = async (
  manifests: Manifests,
  connection: Pick<Connection, "serverKind" | "server">,
  choices: Record<string, ToolChoice>
): Promise<Record<string, ToolChoice | "paid">> => {
  const entries = Object.entries(choices);
  if (!entries.some(([, choice]) => choice === "read")) {
    return choices;
  }
  const manifest =
    connection.serverKind === "native"
      ? await manifests(connection.server)
      : undefined;
  const paid = (tool: string): boolean =>
    connection.serverKind === "native"
      ? manifest !== undefined && isPaid(manifest, tool)
      : isPaidConnectorTool(connection.server, tool);
  return Object.fromEntries(
    entries.map(([tool, choice]) => [
      tool,
      choice === "read" && paid(tool) ? "paid" : choice,
    ])
  );
};

/**
 * The stored choices of the connections to connectors and native suites
 * `request` names (`ConnectApi.toolChoices`), by connection, then tool:
 * `blocked` for a tool an admin blocked over it, which no choice allows,
 * and `paid` for a Read of a tool its connector declares paid now, which
 * no Read lets run.
 */
export const toolChoicesFor = async (
  env: Env,
  request: unknown
): Promise<Record<string, Record<string, StandingToolChoice>>> => {
  const ids = connectErrors.parse(
    "connect.invalid",
    connectionOwnersSchema,
    request
  );
  if (ids.length === 0) {
    return {};
  }
  const db = drizzle(env.DB);
  const asked = inArray(connections.id, ids);
  // Read at once: the connections, their choices, and what is blocked on
  // the connectors and the suites they are of. Each statement binds the IDs
  // alone, which are as many as D1 lets one bind.
  const [rows, stored, onConnectors, onSuites] = await db.batch([
    db
      .select({
        id: connections.id,
        serverKind: connections.serverKind,
        server: connections.server,
        provider: connections.provider,
      })
      .from(connections)
      .where(asked),
    choicesRead(db, ids),
    db
      .select({
        server: connectorBlockedTools.connectorId,
        name: connectorBlockedTools.name,
      })
      .from(connectorBlockedTools)
      .where(
        inArray(
          connectorBlockedTools.connectorId,
          db
            .select({ server: connections.server })
            .from(connections)
            .where(asked)
        )
      ),
    db
      .select({
        provider: suiteBlockedTools.provider,
        name: suiteBlockedTools.name,
      })
      .from(suiteBlockedTools)
      .where(
        inArray(
          suiteBlockedTools.provider,
          db
            .select({ provider: connections.provider })
            .from(connections)
            .where(asked)
        )
      ),
  ]);
  const choices = choicesIn(stored);
  const manifests = manifestsFor(env);
  const chosen = new Map(
    await Promise.all(
      rows.map(
        async (row) =>
          [
            row.id,
            await withoutPaidReads(manifests, row, choices.get(row.id) ?? {}),
          ] as const
      )
    )
  );
  const blockedOver = (row: (typeof rows)[number]): string[] =>
    row.serverKind === "connector"
      ? onConnectors
          .filter(({ server }) => server === row.server)
          .map(({ name }) => name)
      : onSuites
          .filter(({ provider }) => provider === row.provider)
          .map(({ name }) => name);
  return Object.fromEntries(
    rows.map((row) => {
      const { id } = row;
      const over = new Set(blockedOver(row));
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
 * chat's agent's, as core's gate is. Apps' and workflows' calls go by
 * their approved grants.
 */
const heldToChoices = (claims: Pick<CapabilityClaims, "authority">): boolean =>
  claims.authority.subject.type === "agent";

/**
 * The choice of `action` on `connection` a call by `claims` goes by, read
 * now, before anything goes out, with the admin's blocks: both in one
 * batch, so of one moment, and no change of either lands between the two.
 * An admin's block is the last word, whoever calls: `connect.tool_blocked`
 * first; then `connect.tool_off` for a tool set to Never or that nobody
 * chose. Undefined for a call that isn't held to choices
 * (`heldToChoices`), and for a suite's tool nobody chose, called on its
 * owner's own Home: a choice says what the chat's agent may do, and there
 * the owner presses themself (core's home/calls.ts). Never holds there too.
 */
export const requireAllowed = async (
  db: D1Database,
  claims: Pick<CapabilityClaims, "authority" | "origin">,
  connection: Pick<Connection, "id" | "serverKind" | "server" | "provider">,
  action: string
): Promise<Exclude<ToolChoice, "never"> | undefined> => {
  const database = drizzle(db);
  const held = heldToChoices(claims);
  const blocksRead =
    connection.serverKind === "native"
      ? suiteBlocksRead(database, connection.provider)
      : connectorBlocksRead(database, connection.server);
  const [blocks, choices] = held
    ? await database.batch([
        blocksRead,
        database
          .select({ choice: connectionToolChoices.choice })
          .from(connectionToolChoices)
          .where(
            and(
              eq(connectionToolChoices.connectionId, connection.id),
              eq(connectionToolChoices.tool, action)
            )
          ),
      ])
    : [await blocksRead, []];
  if (blocks.some(({ name }) => name === action)) {
    throw connectErrors.create("connect.tool_blocked");
  }
  if (!held) {
    return undefined;
  }
  const choice = toolChoiceSchema.safeParse(choices[0]?.choice).data;
  if (
    choice === undefined &&
    claims.origin.context.type === "home" &&
    connection.serverKind === "native" &&
    suiteRecord(connection.provider) !== undefined
  ) {
    return undefined;
  }
  if (choice === undefined || choice === "never") {
    throw connectErrors.create("connect.tool_off");
  }
  return choice;
};

/**
 * Whether a tool of `toolClass` only reads: the one rule for Read, for a
 * connector's tool (its class by the rules) and a suite's (by what it
 * declares) alike, as core's connections/tool-classes.ts reads the class.
 */
export const onlyReads = (toolClass: ToolClass): boolean =>
  toolClass === "read-own" ||
  toolClass === "read-company" ||
  toolClass === "read-others";

/**
 * `tool` as its choice lets it run (`requireAllowed`): a Read only while
 * the tool only reads now (`readOnly`, a suite's by its class:
 * `onlyReads`; `connect.tool_not_read_only` otherwise) and isn't paid
 * (`connect.tool_paid`); a Write as a change, whatever the tool says of
 * itself, so a call of it the person is there for waits for them; as it is
 * without a choice. A paid tool that only reads stays a read when it is
 * set to Write: its call waits for them because it is paid (call.ts
 * `asksFirst`), and a person's own connection lets only reads through.
 */
export const asChosen = (
  tool: McpTool,
  choice: Exclude<ToolChoice, "never"> | undefined,
  readOnly: boolean = tool.readOnly
): McpTool => {
  if (choice === "read" && !readOnly) {
    throw connectErrors.create("connect.tool_not_read_only");
  }
  if (choice === "read" && tool.paid === true) {
    throw connectErrors.create("connect.tool_paid");
  }
  return choice === "write" && !(tool.paid === true && readOnly)
    ? { ...tool, readOnly: false }
    : tool;
};

/**
 * A connection's tools to choose for, without their choices, and how many
 * more it offers that Grasp never runs, left out of them.
 */
interface Choosable {
  /** How its list stands: a suite's comes with the release. */
  list: ToolListState;
  tools: Omit<ConnectionToolChoice, "choice">[];
  never: number;
}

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
): Promise<Choosable> => {
  if (manifest?.provider !== connection.provider) {
    throw connectErrors.create("connect.server_unavailable");
  }
  const blocked = await suiteBlockedOf(env.DB, connection.provider);
  const declared = Object.entries(manifest.actions);
  const tools = declared
    .filter(([name, action]) => neverIn(name, action) === undefined)
    .map(([name, action]) => {
      const toolClass = toolClassOf(action);
      return {
        name,
        description: action.description,
        readOnly: onlyReads(toolClass),
        class: toolClass,
        blocked: blocked.has(name),
        ...(action.paid === true ? { paid: true as const } : {}),
      };
    });
  return { list: "read", tools, never: declared.length - tools.length };
};

/**
 * Each tool `connection` offers to choose for, without its choice: a
 * connector's as its list was last kept (none read here), by the rules on
 * a connection of its scope, and whether an admin blocked it on its
 * connector, read at once with how its list stands
 * (`readKeptList`); a suite's as its connector (`manifestFor`) declares it.
 */
const choosableTools = async (
  env: Env,
  connection: Connection
): Promise<Choosable> => {
  if (connection.serverKind === "native") {
    const found = await manifestFor(env, connection.server);
    return await nativeTools(env, connection, found?.manifest);
  }
  const { list, tools, blocked } = await readKeptList(env.DB, connection);
  const choosable = tools.flatMap((tool) => {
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
            ...(isPaidConnectorTool(connection.server, tool.name)
              ? { paid: true as const }
              : {}),
          },
        ];
  });
  return { list, tools: choosable, never: tools.length - choosable.length };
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
  if (connection === undefined || connection.status === "disconnected") {
    throw connectErrors.create("connect.connection_not_found");
  }
  return connection;
};

/**
 * Each tool of a connection with its choice (`ConnectApi.connectionToolChoices`),
 * for whoever sets them (`choosesFor`): `role.forbidden` for anyone else.
 * Asked to `load` a connector's list that wasn't read (its read at
 * connecting failed), it does so first (`loadList`), and answers how that
 * left it; a suite's comes with its release.
 */
export const toolChoicesView = async (
  env: Env,
  request: unknown,
  later: (work: Promise<unknown>) => void
): Promise<ConnectionToolChoices> => {
  const { person, connectionId, load } = connectionErrors.parse(
    "connection.invalid",
    connectionToolChoicesRequestSchema,
    request
  );
  const connection = await choosableConnection(env.DB, connectionId);
  if (!choosesFor(person, connection)) {
    throw roleErrors.create("role.forbidden");
  }
  if (
    load === true &&
    connection.serverKind === "connector" &&
    connection.toolListReadAt === null
  ) {
    await loadList(env, connection, later);
  }
  const [{ list, tools, never }, chosen] = await Promise.all([
    choosableTools(env, connection),
    choicesOf(env.DB, connection.id),
  ]);
  const choices = chosen.get(connection.id) ?? {};
  return {
    list,
    never,
    tools: tools
      .map((tool) => ({
        ...tool,
        choice: Object.hasOwn(choices, tool.name)
          ? (choices[tool.name] ?? null)
          : null,
      }))
      .toSorted((a, b) => (a.name < b.name ? -1 : Number(a.name > b.name))),
  };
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
 * server (mcp/server-providers.ts `prepareBuiltIn`) clears its connections'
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
    const { tools } = await nativeTools(env, connection, read?.manifest);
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
  const { tools } = await choosableTools(env, connection);
  return { server, tools };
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
 * The one statement that allows as Read, by `chosenBy`, each of `names`
 * of `connection` still missing a row, still unblocked over it
 * (`unblocked`) and still on its list (`listed`), while it is as read
 * (`connectionAsRead`) and what its tools were read from still stands
 * (`server`): a choice someone made, Never included, and a block landing
 * at the same moment, each stay. One statement for every tool, so that
 * an event right after it counts exactly the rows it inserted. What one
 * press allows (`allowReadTools`), at the time of the press, and what
 * connecting starts allowed (`readsAllowedAtFirst`), at the time the
 * connection was made, alike.
 */
const allowAsRead = (
  db: D1Database,
  connection: Pick<
    Connection,
    "id" | "scope" | "ownerUserId" | "server" | "serverKind" | "provider"
  >,
  names: readonly string[],
  server: SQL,
  chosenBy: string,
  chosenAt: Date
) => {
  const tool = sql`"candidate"."value"`;
  return drizzle(db)
    .insert(connectionToolChoices)
    .select(
      sql`SELECT ${connection.id}, ${tool}, 'read', ${chosenBy}, ${chosenAt.getTime()} FROM json_each(${JSON.stringify(names)}) AS "candidate" WHERE ${connectionAsRead(connection)} AND ${server} AND ${unblocked(connection, tool)} AND ${listed(connection, tool)}`
    )
    .onConflictDoNothing()
    .returning({ tool: connectionToolChoices.tool });
};

/**
 * The tools of `manifest`, the connector of `provider`, that only read, but
 * those Grasp never runs and the paid ones, which ask first: a suite's
 * (`suiteRecord`) only those whose switched class is among `classes`. A
 * mail tool of its whose resource is its mailbox counts as in its person's
 * own mailbox, as core checks its calls (`switchedClassOf`).
 */
const readsOfClasses = (
  manifest: ConnectorManifest,
  provider: string,
  classes: readonly CompanyToolClass[]
): string[] => {
  const of = new Set(classes);
  const switched = suiteRecord(provider) !== undefined;
  return Object.entries(manifest.actions)
    .filter(([name, declared]) => {
      const toolClass = toolClassOf(declared);
      return (
        neverIn(name, declared) === undefined &&
        onlyReads(toolClass) &&
        declared.paid !== true &&
        (!switched || of.has(switchedClassOf(toolClass, mailboxOf(declared))))
      );
    })
    .map(([name]) => name)
    .toSorted();
};

/**
 * What a new native connection starts with (credentials/oauth.ts
 * `storeConnection`, the act of connecting and nothing else): the write, for
 * the batch that stores it, that allows as Read each tool its connector's
 * manifest declares that only reads, but those Grasp never runs, the paid ones
 * and a suite's whose class is off for everyone (`readsOfClasses`; `classes`,
 * those on for anyone as core sent them with the consent or the key): what
 * one press of "Allow the tools that only read" allows on it right after
 * (`allowReadTools`), blocks included, which the write's guard leaves
 * out. Whether a tool only reads is its manifest's declaration, by the
 * class rules, never a server's word. A client's connector's tools are
 * those of its version live as read, written only while that version is
 * still live. None for a connection to a connector, whose list is read
 * only once it is stored, or one whose server declares no tools of its
 * provider (an admin connection's extra grant, the HR platform's).
 * Chosen at `madeAt`, the connection's `created_at`, which tells them from
 * every Read chosen since (`withdrawStartedReads`).
 */
export const readsAllowedAtFirst = async (
  env: Env,
  connection: Pick<
    Connection,
    "id" | "scope" | "ownerUserId" | "server" | "serverKind" | "provider"
  >,
  classes: readonly CompanyToolClass[],
  chosenBy: string,
  madeAt: Date
): Promise<BatchItem<"sqlite">[]> => {
  if (connection.serverKind !== "native") {
    return [];
  }
  const found = await manifestFor(env, connection.server);
  if (found?.manifest.provider !== connection.provider) {
    return [];
  }
  const names = readsOfClasses(found.manifest, connection.provider, classes);
  if (names.length === 0) {
    return [];
  }
  const server =
    found.liveVersion === undefined
      ? sql`1`
      : sql`EXISTS (SELECT 1 FROM ${clientConnectors} WHERE ${clientConnectors.id} = ${connection.server} AND ${clientConnectors.liveVersion} = ${found.liveVersion})`;
  return [allowAsRead(env.DB, connection, names, server, chosenBy, madeAt)];
};

/**
 * Takes back, as the system, the Reads connecting started the new
 * connection `connectionId` to a suite with (`readsAllowedAtFirst`) for
 * its tools of `classes` (`ConnectApi.withdrawStartedReads`): core sends the classes it
 * sent with the consent or the key that changed before it read them
 * again, once connect stored the connection (core's connections/tool-classes.ts
 * `withdrawReadsChangedSince`). Turned off meanwhile, a class's reads
 * would otherwise start allowed though it was off, and run once it is on
 * again; turned on again, they would be allowed by that. Only a Read that
 * connecting wrote goes (chosen at the connection's `created_at`), in one
 * statement: Never, Write, a block, and a Read someone chose since, by
 * hand or with one press, stay. One counted event says
 * how many it took back; none when it took back none.
 */
export const withdrawStartedReads = async (
  env: Env,
  request: unknown
): Promise<{ withdrawn: number }> => {
  const { connectionId, classes } = connectionErrors.parse(
    "connection.invalid",
    withdrawStartedReadsSchema,
    request
  );
  const db = drizzle(env.DB);
  const connection = await db
    .select()
    .from(connections)
    .where(eq(connections.id, connectionId))
    .get();
  // Any other app's reads started allowed whatever the classes.
  if (
    connection?.serverKind !== "native" ||
    suiteRecord(connection.provider) === undefined
  ) {
    return { withdrawn: 0 };
  }
  const found = await manifestFor(env, connection.server);
  if (found?.manifest.provider !== connection.provider) {
    return { withdrawn: 0 };
  }
  const names = readsOfClasses(found.manifest, connection.provider, classes);
  if (names.length === 0) {
    return { withdrawn: 0 };
  }
  const {
    written: [rows],
  } = await recordEventWith(
    env,
    [
      db
        .delete(connectionToolChoices)
        .where(
          and(
            eq(connectionToolChoices.connectionId, connection.id),
            eq(connectionToolChoices.choice, "read"),
            eq(connectionToolChoices.chosenAt, connection.createdAt),
            // One parameter however many: D1 takes at most 100.
            sql`${connectionToolChoices.tool} IN (SELECT value FROM json_each(${JSON.stringify(names)}))`
          )
        )
        .returning({ tool: connectionToolChoices.tool }),
    ],
    connectionEvent(null, "connection.tool.chosen", connection.id, {
      bulk: "reads",
      provider: connection.provider,
      // Which classes changed while it connected, as core sent them.
      classes: classes.toSorted().join(" "),
      outcome: "ok",
      reason: "class_changed",
    }),
    {
      from: connections,
      where: sql`${connections.id} = ${connection.id} AND changes() > 0`,
      counted: { withdrawn: sql`SELECT changes()` },
    }
  );
  return { withdrawn: Array.isArray(rows) ? rows.length : 0 };
};

/**
 * Allows in chats, as Read, every tool of a connection that only reads,
 * isn't paid, that nobody chose for yet and no admin blocked, but those
 * core leaves out (`except`: a suite's tools whose class is off for everyone)
 * (`ConnectApi.allowReadTools`): what its admin or owner does in one go
 * for a connection to a connector, which starts with no choice, or for a
 * read listed or turned on since connecting. A choice someone made, Never
 * included, stays, and so does one made, or a block, landing as this runs
 * (`allowAsRead`). One event records how many it wrote, counted right
 * after its one write in the same transaction; none when it wrote none.
 * How many it allowed, as written.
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
    choicesOf(env.DB, connection.id),
  ]);
  const choices = chosen.get(connection.id) ?? {};
  const names = tools
    .filter(
      ({ name, readOnly, paid, blocked }) =>
        !left.has(name) &&
        readOnly &&
        paid !== true &&
        !blocked &&
        !Object.hasOwn(choices, name)
    )
    .map(({ name }) => name)
    .toSorted();
  if (names.length === 0) {
    return { allowed: 0 };
  }
  const {
    written: [rows],
  } = await recordEventWith(
    env,
    [allowAsRead(env.DB, connection, names, server, person.userId, new Date())],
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
  paid?: true;
}[] =>
  suiteRecord(provider) === undefined
    ? []
    : releaseManifests()
        .filter((each) => each.provider === provider && each.mcp === undefined)
        .flatMap(({ actions }) =>
          Object.entries(actions).flatMap(([name, declared]) =>
            neverIn(name, declared) === undefined
              ? [
                  {
                    name,
                    description: declared.description,
                    class: toolClassOf(declared),
                    ...(declared.paid === true ? { paid: true as const } : {}),
                  },
                ]
              : []
          )
        );

/**
 * A suite's tools for an admin (`ConnectApi.suiteTools`): each its
 * release declares, with its class and whether it is blocked, by name.
 */
export const suiteTools = async (
  env: Env,
  request: unknown
): Promise<ConnectorTools> => {
  const { person, provider } = connectionErrors.parse(
    "connection.invalid",
    suiteToolsRequestSchema,
    request
  );
  if (!isAdmin(person.role)) {
    throw roleErrors.create("role.forbidden");
  }
  const blocked = await suiteBlockedOf(env.DB, provider);
  // A suite's tools come with the release: there is no list to read. It
  // leaves out the tools Grasp never runs (`suiteToolsOf`), where a
  // connector's view counts them; no suite of the release declares one,
  // which tool-choices-suite.test.ts holds.
  return {
    lists: "read",
    tools: suiteToolsOf(provider)
      .map((tool) => ({ ...tool, blocked: blocked.has(tool.name) }))
      .toSorted((a, b) => (a.name < b.name ? -1 : Number(a.name > b.name))),
  };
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
 * where it can. Read only for a tool that only reads now and isn't paid,
 * which asks first (`connection.tool_paid`); Read or Write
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
  // A tool its connection lists was judged there, a native one with its
  // declaration (`choosableTools`).
  if (choice !== "never" && found === undefined && isNeverTool(tool)) {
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
  if (choice === "read" && found.paid === true) {
    return connectionErrors.create("connection.tool_paid");
  }
  // A person's own connection is used with no grant only to read, signed
  // read-only (core's permissions/ungranted-reads.ts): a read held as a change
  // there would be refused at every call, so a read of theirs is Read or Never.
  // A paid one is held as the read it is (`asChosen`), so it can ask first.
  if (
    choice === "write" &&
    found.readOnly &&
    found.paid !== true &&
    connection.scope === "personal"
  ) {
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
  const storedChoices = await choicesOf(env.DB, connection.id);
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
