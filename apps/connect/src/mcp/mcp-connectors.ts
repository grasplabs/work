import { mcpConnectorSource } from "@grasp-os/compiler/connector-source";
import type { McpConnectorFields } from "@grasp-os/compiler/connector-source";
import {
  classByRules,
  connectorManifestSchema,
  mcpServerAddress,
  readsMailByRules,
  topNames,
} from "@grasp-os/runtime/connector";
import type { ConnectorManifest } from "@grasp-os/runtime/connector";
import { connectErrors } from "@grasp-os/shared/connect";
import {
  connectionCallbackPath,
  connectionOwnersSchema,
} from "@grasp-os/shared/connections";
import { connectionErrors } from "@grasp-os/shared/connections-api";
import type { ConnectorExists } from "@grasp-os/shared/connections-api";
import type {
  ActionShape,
  ConnectorContract,
  ConnectorContractAction,
} from "@grasp-os/shared/connector-contracts";
import { connectorToolsRequestSchema } from "@grasp-os/shared/connector-tools";
import type {
  ConnectorTools,
  ToolListState,
} from "@grasp-os/shared/connector-tools";
import {
  addBuiltConnectorSchema,
  checkServerSchema,
} from "@grasp-os/shared/connectors";
import type {
  AddBuiltConnector,
  ServerCheck,
} from "@grasp-os/shared/connectors";
import { connectionIdSchema } from "@grasp-os/shared/ids";
import { allInOrder } from "@grasp-os/shared/in-order";
import { canonicalJson } from "@grasp-os/shared/json";
import type { Json } from "@grasp-os/shared/json";
import { errorFields, log } from "@grasp-os/shared/log";
import { isAdmin, roleErrors } from "@grasp-os/shared/roles";
import type { ToolClass } from "@grasp-os/shared/tool-classes";
import { waitUntil } from "cloudflare:workers";
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lte,
  notExists,
  or,
  sql,
} from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { recordEvents, recordEventsIf } from "../audit.ts";
import {
  classesOf,
  keptToolClasses,
  storedSchema,
} from "../calls/tool-rules.ts";
import {
  auditRefusal,
  connectionEvent,
} from "../connectors/connection-audit.ts";
import type { Connection } from "../connectors/connections.ts";
import { manifestIn, releaseOf } from "../connectors/connector-isolate.ts";
import { refusesClient } from "../credentials/oauth-client.ts";
import { connectorCredentialFor, pausedWait } from "../credentials/tokens.ts";
import { vaultFor } from "../credentials/vault.ts";
import type { Vault } from "../credentials/vault.ts";
import {
  connections,
  connectionToolChoices,
  connectionTools,
  connectorBlockedTools,
  connectors,
  connectorVersions,
} from "../db/schema.ts";
import { ownerErased } from "../erasure/erased-people.ts";
import {
  companyAddressOf,
  companyRoute,
  outbound,
} from "../network/company-network.ts";
import { pauseAsked } from "../network/pause.ts";
import {
  maxListedTools,
  paramHeadersOf,
  readableTools,
} from "./listed-tools.ts";
import type { ConnectorTool } from "./listed-tools.ts";
import {
  discoverSignIn,
  enteredClient,
  hostsOf,
  isPublicName,
  serverCheck,
} from "./mcp-discovery.ts";
import {
  handshakeMethods,
  McpError,
  mcpHeaderValue,
  modernMcpServer,
} from "./mcp.ts";
import type { McpServer, McpTool, McpToolResult } from "./mcp.ts";
import {
  actionNamePattern,
  servedSchema,
  textAnswer,
} from "./served-schemas.ts";
import {
  atItsAddress,
  builtIn,
  isPaidConnectorTool,
  offAddress,
  connectorAt,
  manifestOf,
  connectorRow,
  isDuplicate,
  keyRow,
  networkAddressOf,
  sameServer,
  serverOf,
  serverColumns,
  signInRow,
} from "./server-providers.ts";
import type { ConnectorRow } from "./server-providers.ts";

// Connectors served through a vendor's MCP server, and connections to
// them: the one connection kind, always to a connector. A built-in of the
// release declares its server in its manifest (`defineConnector`'s
// `mcp`), and connect learns how it signs in and registers there on its
// first connection (server-providers.ts `prepareBuiltIn`). Any other
// is made from its URL (GRA-1375): an admin enters it, core generates the
// one-line `defineConnector({ id, name, mcp })` and builds it, and
// connect keeps it as the connector's version (GRA-2325), checks where it
// leads, learns how it signs in and registers there (mcp-discovery.ts),
// and keeps that as its state in `connectors`. People then connect to
// either as to any app (credentials/oauth.ts, server-providers.ts), and connect
// alone holds their tokens.
//
// Everything the server says is untrusted (threat model on GRA-1375):
// - its tool list is read when the last read's `ttlMs` (an hour at most)
//   ran out, checked tool by tool, and kept whole: a tool whose schemas
//   are too deep or too large, whose name a call couldn't carry, or that
//   asks for headers connect won't send, isn't kept, and a name listed
//   twice is kept for neither;
// - each change of a list is audited once, with counts of the tools
//   added, removed and changed (a new tool is callable at once when its
//   class is on: Nick's decision on GRA-2306), and a list is fresh for a
//   minute at least, so no server makes connect read it on every call;
// - each tool's class is computed from the list as kept now
//   (calls/tool-rules.ts), never stored, so a changed tool is classed again and
//   a removed one serves no call, contract or binding;
// - a tool an admin blocked on the connector is offered to nobody and
//   refused at the call, before anything goes out;
// - a call goes only to the server's own URL, by POST, as `tools/call` of
//   the one tool it names, or as `tools/list` (`serverFor`), after an
//   older server's handshake where it speaks only that (mcp.ts), with the
//   connection's credential added there and nowhere else; no redirect is
//   followed, and every answer is capped and read as mcp.ts reads them;
// - the one other request is a DELETE with no body to that URL, ending
//   the session the handshake opened once nothing more goes in it: no
//   JSON-RPC message, so it runs no tool and `allows` has nothing to
//   check; never after a tool call that got no answer, which the server
//   may still be running, nor once an answer paused the connection;
// - what a server says of its own call (its provenance, that it did
//   nothing, what it changed) isn't taken: a remote write that failed is
//   of unknown outcome (calls/policy.ts).

/** Longest a tool list is fresh, whatever the server says. */
const maxListTtlMs = 60 * 60 * 1000;

/** Shortest a tool list is fresh, whatever the server says. */
const minListTtlMs = 60 * 1000;

/** How long a tool list is fresh when the server doesn't say. */
const defaultListTtlMs = 5 * 60 * 1000;

/**
 * Least time between two reads of one connection's tool list after an
 * answer (`refreshLater`): longer than a read may take, so asks at once
 * start one read, and a server that failed isn't asked again at every ask.
 * A list its server keeps fresh for less is read again after this, for
 * offers and search; calls and requests read it live once it is stale.
 */
const laterReadGapMs = 5 * 60 * 1000;

/**
 * Most tools one statement keeps: D1 binds at most 100 parameters a
 * statement, a kept tool takes six, and the condition it is kept on a few.
 */
const toolsPerInsert = 14;

/**
 * The fields of the connector `manifest` describes when it is exactly a
 * connector made from a URL with ID `id`: one `defineConnector` of its
 * name, title and server, with nothing of its own (no tools, hosts, sign-in
 * or syncs).
 */
const generatedFields = (
  manifest: ConnectorManifest,
  id: string
): McpConnectorFields | undefined => {
  const { name, title, mcp } = manifest;
  const registration = mcp?.registration;
  // Grasp's own app and a pinned sign-in are a built-in's alone
  // (server-providers.ts).
  return name === id &&
    title !== undefined &&
    mcp !== undefined &&
    mcp.oauth === undefined &&
    registration !== undefined &&
    registration !== "grasp"
    ? { name, title, mcp: { ...mcp, registration } }
    : undefined;
};

/**
 * Refuses a server the catalog has an entry for already, `held` if it has
 * one, a built-in of this release or a connector made from a URL, with which
 * one: its ID and title as the catalog names it, and never its URL.
 */
export const refuseHeld = (
  held: Awaited<ReturnType<typeof connectorAt>>
): void => {
  if (held === undefined) {
    return;
  }
  const { id: connector, name } = held;
  const details: ConnectorExists = {
    connector,
    ...(name !== undefined && { name }),
  };
  throw connectionErrors.create("connection.connector_exists", details);
};

/**
 * What adding the server at a URL needs, for an admin about to
 * (`ConnectApi.checkServer`): refused as `addConnector` refuses it where
 * the catalog has the server or its address isn't a public name, before
 * anything is asked of it. Nothing is registered or kept, but each check is
 * recorded, as connect asks a host its admin chose: who asked, the host,
 * and what came of it.
 */
export const checkServer = async (
  env: Env,
  request: unknown
): Promise<ServerCheck> => {
  const { person, url } = connectionErrors.parse(
    "connection.invalid",
    checkServerSchema,
    request
  );
  const server = new URL(url);
  const { host } = server;
  let found: ServerCheck;
  try {
    if (!isAdmin(person.role)) {
      throw roleErrors.create("role.forbidden");
    }
    refuseHeld(await connectorAt(env.DB, server.href));
    if (!(await isPublicName(server))) {
      throw connectionErrors.create("connection.server_refused");
    }
    found = await serverCheck(server, waitUntil);
  } catch (error) {
    await auditRefusal(env, person, "connector.checked", {
      host,
      outcome: "refused",
      reason:
        roleErrors.codeOf(error) ??
        connectionErrors.codeOf(error) ??
        "internal",
    });
    throw error;
  }
  await recordEvents(env, [
    connectionEvent(person, "connector.checked", undefined, {
      host,
      signIn: found.signIn,
      outcome: "ok",
    }),
  ]);
  return found;
};

/** The hosts an entered client is used at, as the audit log names them. */
type SignInHosts = ReturnType<typeof hostsOf>;

/**
 * What a new connector keeps of its server's sign-in (`signInRow`), with
 * the `client` the admin entered, if any, and the hosts it is used at.
 * Before it is sent anywhere or sealed, they must still be the ones the
 * admin was shown, where it goes and where people sign in: the server may
 * name others by now. Then it is refused when the service turns it down,
 * as nothing replaces it once the connector is there. `refused` records
 * either, with the hosts the server names. A revocation endpoint on any
 * other host is not kept (mcp-discovery.ts `revocationOf`).
 */
const signInWith = async (
  client: AddBuiltConnector["client"],
  vault: Vault,
  id: string,
  server: URL,
  origin: string,
  refused: (reason: string, hosts: SignInHosts) => Promise<void>
) => {
  const entered =
    client === undefined
      ? undefined
      : enteredClient({ id: client.id, secret: client.secret });
  const signIn = await discoverSignIn(server, entered);
  if (client === undefined) {
    return {
      row: await signInRow(vault, id, signIn, origin),
      hosts: undefined,
    };
  }
  const hosts = hostsOf(signIn);
  if (
    hosts.tokenHost !== client.tokenHost ||
    hosts.authorizationHost !== client.authorizationHost
  ) {
    await refused("connection.sign_in_changed", hosts);
    throw connectionErrors.create("connection.sign_in_changed");
  }
  const { id: clientId, secret } = client;
  const row = await signInRow(vault, id, signIn, origin, entered);
  if (
    await refusesClient(
      row.tokenEndpoint,
      row.clientAuthentication,
      { id: clientId, secret: secret ?? "" },
      {
        redirectUri: new URL(connectionCallbackPath, origin).href,
        resource: row.resource,
      }
    )
  ) {
    await refused("connection.client_refused", hosts);
    throw connectionErrors.create("connection.client_refused");
  }
  return { row, hosts };
};

/**
 * Refuses a new connector whose `server` connect may not reach: at its
 * `address` in the company's network, or else on the public internet.
 */
const checkReach = async (
  env: Env,
  server: URL,
  address: string | undefined
): Promise<void> => {
  if (address === undefined) {
    if (!(await isPublicName(server))) {
      throw connectionErrors.create("connection.server_refused");
    }
    return;
  }
  // An address each event of its connections can name. Its sign-in,
  // discovered and registered at the server, would be read from the public
  // internet: its manifest takes a key in a header only there
  // (`mcpManifestSchema`).
  if (companyAddressOf(address) === undefined) {
    throw connectionErrors.create("connection.invalid");
  }
  if (companyRoute(env) === undefined) {
    throw connectionErrors.create("connection.company_network_unavailable");
  }
};

/**
 * Adds a connector made from its server's URL, for an admin: core generated its source from what the admin entered and built
 * it (core's connections/connections.ts `addConnector`). Connect reads its
 * manifest by loading its code, and keeps it only as the platform generated it:
 * the source must be exactly `mcpConnectorSource` of the manifest's own fields,
 * so no source a person or an agent wrote is kept or run (GRA-2325);
 * what they write is proposed instead (connectors/client-connectors.ts). Its
 * code is taken as core built it, not built again here: it is run only to read
 * that manifest, in an isolate that reaches nothing. Then its server is
 * checked: inside the company's network as its manifest says, through the
 * company network's route, or else its name resolved to public addresses
 * only. Then its sign-in learned and connect registered there (or the
 * client the admin entered kept, its secret sealed, unless its sign-in is
 * no longer the one they were shown or turns it down: `signInWith`), and
 * its version and row written with its event. Its ID.
 */
export const addConnector = async (
  env: Env,
  request: unknown
): Promise<{ id: string }> => {
  const { person, origin, id, source, code, compiler, client } =
    connectionErrors.parse(
      "connection.invalid",
      addBuiltConnectorSchema,
      request
    );
  // Before its code runs at all.
  if (!isAdmin(person.role)) {
    await auditRefusal(env, person, "connector.added", {
      connector: id,
      outcome: "refused",
      reason: "role.forbidden",
    });
    throw roleErrors.create("role.forbidden");
  }
  const read = connectorManifestSchema.safeParse(
    await manifestIn(env.LOADER, code)
  );
  const fields = read.success ? generatedFields(read.data, id) : undefined;
  if (
    !read.success ||
    fields === undefined ||
    source !== mcpConnectorSource(fields) ||
    (client !== undefined) !== (fields.mcp.registration === "client")
  ) {
    // Not what core generates from an admin's fields: recorded, as only
    // core reaches this.
    await auditRefusal(env, person, "connector.added", {
      connector: id,
      outcome: "refused",
      reason: "connection.invalid",
    });
    throw connectionErrors.create("connection.invalid");
  }
  const { mcp } = fields;
  const server = new URL(mcp.url);
  const header =
    typeof mcp.registration === "object" ? mcp.registration.header : null;
  const address = networkAddressOf(mcp);
  const detail = {
    host: server.host,
    auth: header === null ? "oauth" : "header",
    ...(address !== undefined && { companyNetwork: address }),
  };
  // One catalog entry per server, before anything is asked of it or
  // registered there. Two adds at once may both pass: the insert's unique
  // index refuses the second.
  refuseHeld(await connectorAt(env.DB, server.href));
  await checkReach(env, server, address);
  const vault = await vaultFor(env);
  if (vault === undefined) {
    throw connectionErrors.create("connection.provider_unavailable");
  }
  const now = new Date();
  const version = await releaseOf({ manifest: read.data, code });
  const refused = async (reason: string, named: SignInHosts): Promise<void> => {
    await auditRefusal(env, person, "connector.added", {
      ...detail,
      connector: id,
      ...named,
      outcome: "refused",
      reason,
    });
  };
  const { row: signIn, hosts } =
    header === null
      ? await signInWith(
          client,
          vault,
          id,
          server,
          new URL(origin).origin,
          refused
        )
      : { row: keyRow(header), hosts: undefined };
  const row: typeof connectors.$inferInsert = {
    id,
    ...serverColumns(server.href),
    version,
    ...signIn,
    createdBy: person.userId,
    createdAt: now,
  };
  try {
    const db = drizzle(env.DB);
    await recordEvents(
      env,
      [
        connectionEvent(person, "connector.added", undefined, {
          ...detail,
          connector: id,
          version,
          ...(typeof row.registration === "string" && {
            registration: row.registration,
          }),
          ...hosts,
          outcome: "ok",
        }),
      ],
      [
        db.insert(connectorVersions).values({
          id: version,
          connector: id,
          source,
          code,
          manifest: read.data,
          provenance: { generatedBy: "platform", from: "url", compiler },
          createdBy: person.userId,
          createdAt: now,
        }),
        db.insert(connectors).values(row),
      ]
    );
  } catch (error) {
    if (hosts !== undefined) {
      // Nothing was added, but the client went out.
      await refused(
        isDuplicate(error) ? "connection.connector_exists" : "internal",
        hosts
      );
    }
    if (isDuplicate(error)) {
      refuseHeld(await connectorAt(env.DB, server.href));
      throw connectionErrors.create("connection.connector_exists");
    }
    throw error;
  }
  return { id };
};

/**
 * A client for `connection`'s server that sends only what `allows` lets
 * through, an older server's handshake, and the bodyless DELETE ending
 * the session that handshake opened (unless an answer of the server
 * paused the connection), to the connector's own address, with the
 * connection's credential; none once its connector moved from
 * `admitted`, the server a call's tool was read from. While its row is
 * for another address than its manifest names now (a release moved its
 * server or changed the settings in its address, and nobody has connected
 * since, which moves the row: server-providers.ts `prepareBuiltIn`),
 * none either, and `connect.connection_inactive` before any credential is
 * read: it is to be connected again. Nothing is written on that answer,
 * as an isolate of the release before may still be serving the same
 * database. It speaks `speaks` alone, the protocol version that tool was
 * read in, or finds out which the server speaks (mcp.ts
 * `modernMcpServer`).
 */
const serverFor = async (
  env: Env,
  connection: Connection,
  allows: (method: string, name: string | null) => boolean,
  admitted?: ConnectorRow,
  speaks?: string
) => {
  const [row, manifest] = await Promise.all([
    connectorRow(env.DB, connection.server),
    manifestOf(env.DB, connection.server),
  ]);
  const mcp = manifest?.mcp;
  if (
    row !== undefined &&
    mcp !== undefined &&
    row.url !== mcpServerAddress(mcp)
  ) {
    throw connectErrors.create("connect.connection_inactive");
  }
  if (
    row === undefined ||
    mcp === undefined ||
    (admitted !== undefined && !sameServer(row, serverOf(admitted)))
  ) {
    throw connectErrors.create("connect.server_unavailable");
  }
  const { credential, companyNetwork } = await connectorCredentialFor(
    env,
    connection.id
  );
  // A release may have moved the connector while its credential was read,
  // and the credential read since be the new server's: it goes only to
  // the server the row still names.
  const still = await connectorRow(env.DB, connection.server);
  if (!sameServer(still, serverOf(row))) {
    throw connectErrors.create("connect.server_unavailable");
  }
  // Its credential goes only the way its manifest says the server is
  // reached: a server inside the network never over the internet, nor
  // another through the company network.
  if (companyNetwork !== networkAddressOf(mcp)) {
    throw connectErrors.create("connect.server_unavailable");
  }
  const send = outbound(env, companyNetwork);
  // Whether an answer of this server paused the connection: nothing more
  // goes to it then, a session's end included (credentials/tokens.ts
  // `pauseFor`).
  let paused = false;
  return modernMcpServer(
    row.url,
    async (request) => {
      // The end of a session (`ModernMcpServer.close`): a DELETE with no
      // body, so no JSON-RPC message, no method and no tool, which runs
      // nothing at the server and ends only the session this client was
      // given (its ID), so `allows` has nothing to read in it.
      const ending = request.method === "DELETE" && request.body === null;
      if (
        request.url !== row.url ||
        (ending && paused) ||
        !(
          ending ||
          (request.method === "POST" &&
            (handshakeMethods.has(request.headers.get("mcp-method") ?? "") ||
              allows(
                request.headers.get("mcp-method") ?? "",
                request.headers.get("mcp-name")
              )))
        )
      ) {
        throw new McpError("Connect doesn't send that request");
      }
      const headers = new Headers(request.headers);
      for (const [name, value] of Object.entries(credential.headers)) {
        headers.set(name, value);
      }
      const response = await send(
        new Request(request, { headers, redirect: "manual" })
      );
      // A server that asks every caller to wait pauses the connection, as a
      // native connector's provider does at the egress; but for its answer
      // to a session's end, which nothing waits for: the call is answered.
      if (!ending) {
        paused ||=
          (await pauseAsked(env.DB, connection.id, response, {
            connector: connection.server,
          })) !== undefined;
      }
      return response;
    },
    speaks
  );
};

/** A tool as JSON whose keys a server may reorder without changing it. */
const toolJson = (tool: ConnectorTool): string =>
  canonicalJson({ ...tool, annotations: { ...tool.annotations } });

/** Orders tools by name, which a list holds each of once. */
const byName = (a: ConnectorTool, b: ConnectorTool): number =>
  a.name < b.name ? -1 : 1;

/** A kept row as the tool it is. */
const keptTool = (row: typeof connectionTools.$inferSelect): ConnectorTool => ({
  name: row.name,
  description: row.description,
  inputSchema: storedSchema(row.inputSchema),
  outputSchema:
    row.outputSchema === null ? undefined : storedSchema(row.outputSchema),
  annotations: row.annotations,
});

/**
 * How the list of a connection marked as `marks` stands: read, else tried
 * without one kept (that read failed, or is still on its way), else not
 * read yet. A read at connecting that failed leaves no mark (`readToolList`),
 * so its list is one not read yet.
 */
const listStateOf = (
  marks: Pick<Connection, "toolListReadAt" | "toolListTriedAt">
): ToolListState => {
  if (marks.toolListReadAt !== null) {
    return "read";
  }
  return marks.toolListTriedAt === null ? "unread" : "failed";
};

/**
 * `connection`'s list as kept, read in one batch so the three belong
 * together: how it stands (`listStateOf`), the tools it holds, and the
 * names an admin blocked on its connector. `connect.connection_not_found`
 * for one disconnected since `connection` was read: while its list loaded,
 * say. One whose connector is at an address the release no longer names
 * (`offAddress`) holds no list read there: none was read where it is now.
 */
export const readKeptList = async (
  d1: D1Database,
  connection: Pick<Connection, "id" | "server">
): Promise<{
  list: ToolListState;
  tools: ConnectorTool[];
  blocked: Set<string>;
}> => {
  const db = drizzle(d1);
  const [off, [[marks], rows, blocked]] = await Promise.all([
    offAddress(d1, [connection.server]),
    db.batch([
      db
        .select({
          status: connections.status,
          toolListReadAt: connections.toolListReadAt,
          toolListTriedAt: connections.toolListTriedAt,
        })
        .from(connections)
        .where(eq(connections.id, connection.id)),
      db
        .select()
        .from(connectionTools)
        .where(eq(connectionTools.connectionId, connection.id)),
      db
        .select({ name: connectorBlockedTools.name })
        .from(connectorBlockedTools)
        .where(eq(connectorBlockedTools.connectorId, connection.server)),
    ]),
  ]);
  if (marks === undefined || marks.status === "disconnected") {
    throw connectErrors.create("connect.connection_not_found");
  }
  return {
    list: off.size > 0 ? "unread" : listStateOf(marks),
    tools: off.size > 0 ? [] : rows.map(keptTool),
    blocked: new Set(blocked.map(({ name }) => name)),
  };
};

/** The tools kept for `connectionId` at its last read. */
export const keptTools = async (
  db: D1Database,
  connectionId: string
): Promise<ConnectorTool[]> => {
  const rows = await drizzle(db)
    .select()
    .from(connectionTools)
    .where(eq(connectionTools.connectionId, connectionId));
  return rows.map(keptTool);
};

/**
 * How `after` differs from `before`, lists of one connection's tools:
 * how many tools it added and removed, how many it kept by name but
 * changed, and of those how many the rules class otherwise now.
 */
const listChanges = (
  before: readonly ConnectorTool[],
  after: readonly ConnectorTool[],
  scope: Connection["scope"]
): { added: number; removed: number; changed: number; reclassed: number } => {
  const old = new Map(before.map((tool) => [tool.name, tool]));
  const kept = after.flatMap((tool) => {
    const was = old.get(tool.name);
    return was === undefined ? [] : [{ was, now: tool }];
  });
  const changed = kept.filter(
    ({ was, now }) => toolJson(was) !== toolJson(now)
  );
  return {
    added: after.length - kept.length,
    removed: before.length - kept.length,
    changed: changed.length,
    reclassed: changed.filter(
      ({ was, now }) => classByRules(was, scope) !== classByRules(now, scope)
    ).length,
  };
};

/** A connection's tools, the protocol version they were read in, and when. */
interface ToolList {
  tools: ConnectorTool[];
  speaks: string;
  readAt: Date;
}

/**
 * `connection`'s kept tool list while it is fresh at `now`: the tools as
 * kept now, with the version they were read in and when, read at once
 * with its freshness so the four belong together. Undefined once it is
 * stale, as the connection was read or as it is now (its list cleared
 * since: its connector moved, or it was signed in again), or for tools
 * kept without a version, which are read again. Fresh or not, a list kept
 * at an address the release no longer names is not offered
 * (`connect.connection_inactive`): its connection is to be connected
 * again. A fresh one's address is read at once with it.
 */
const freshList = async (
  d1: D1Database,
  connection: Connection,
  now: number
): Promise<ToolList | undefined> => {
  if ((connection.toolListFreshUntil?.getTime() ?? 0) <= now) {
    const off = await offAddress(d1, [connection.server]);
    if (off.size > 0) {
      throw connectErrors.create("connect.connection_inactive");
    }
    return undefined;
  }
  const db = drizzle(d1);
  const [[last], rows] = await db.batch([
    db
      .select({
        url: connectors.url,
        freshUntil: connections.toolListFreshUntil,
        readAt: connections.toolListReadAt,
        speaks: connections.toolListProtocolVersion,
      })
      .from(connections)
      .leftJoin(connectors, eq(connectors.id, connections.server))
      .where(eq(connections.id, connection.id)),
    db
      .select()
      .from(connectionTools)
      .where(eq(connectionTools.connectionId, connection.id)),
  ]);
  const url = last?.url ?? null;
  if (url !== null && !atItsAddress({ id: connection.server, url })) {
    throw connectErrors.create("connect.connection_inactive");
  }
  if (
    last === undefined ||
    (last.freshUntil?.getTime() ?? 0) <= now ||
    last.readAt === null ||
    last.speaks === null
  ) {
    return undefined;
  }
  return {
    tools: rows.map(keptTool),
    speaks: last.speaks,
    readAt: last.readAt,
  };
};

/**
 * `connection`'s tools as its server lists them now, and the protocol
 * version it listed them in: as kept while the last read is fresh, read
 * again and kept whole, with that version, once it isn't. Throws
 * `connect.server_unsupported` when the server speaks no version connect
 * does, and `connect.server_unavailable` when the list can't be read.
 */
const currentList = async (
  env: Env,
  connection: Connection
): Promise<ToolList> => {
  const now = Date.now();
  const fresh = await freshList(env.DB, connection, now);
  if (fresh !== undefined) {
    return fresh;
  }
  const db = drizzle(env.DB);
  let listed: Awaited<ReturnType<ReturnType<typeof modernMcpServer>["list"]>>;
  try {
    const server = await serverFor(
      env,
      connection,
      (method) => method === "tools/list"
    );
    try {
      listed = await server.list(maxListedTools);
    } finally {
      // After the answer, whether the list was read or not: nothing more
      // goes in its session.
      waitUntil(server.close());
    }
  } catch (error) {
    if (error instanceof McpError && error.version === "unsupported") {
      throw connectErrors.create("connect.server_unsupported");
    }
    if (error instanceof McpError) {
      throw connectErrors.create("connect.server_unavailable");
    }
    // Its server asked every caller to wait (the connection paused): the
    // list can't be read until the wait is over.
    const paused = pausedWait(error);
    if (paused !== undefined) {
      throw connectErrors.create("connect.server_unavailable", {
        retryAfterSeconds: Math.ceil(paused.retryAfterMs / 1000),
      });
    }
    throw error;
  }
  const tools = readableTools(listed.tools);
  // Kept only for the connection as it was when the list was asked for:
  // still active, not changed since (signed in again, disconnected), its
  // person not being erased, and its list not kept since by another read,
  // so of reads at once one keeps its list and records the change.
  const asAsked = sql`EXISTS (SELECT 1 FROM ${connections} WHERE ${connections.id} = ${connection.id} AND ${connections.status} = 'active' AND ${connections.updatedAt} = ${connection.updatedAt.getTime()} AND ${connections.toolListReadAt} IS ${connection.toolListReadAt?.getTime() ?? null} AND NOT ${ownerErased(connection.id)})`;
  /** Keeps this read as the list's last, where `condition` holds. */
  const readKept = (condition: SQL) =>
    db
      .update(connections)
      .set({
        toolListReadAt: new Date(now),
        toolListProtocolVersion: listed.speaks,
        toolListFreshUntil: new Date(
          now +
            Math.min(
              Math.max(listed.ttlMs ?? defaultListTtlMs, minListTtlMs),
              maxListTtlMs
            )
        ),
      })
      .where(and(eq(connections.id, connection.id), condition));
  // What each tool may do was chosen for the tool listed then, and a choice
  // names a tool of the list kept (calls/tool-choices.ts refuses one that
  // doesn't): a choice of a tool this list doesn't hold goes with it, and
  // so does one of a tool the list kept until now doesn't hold, left
  // before this rule held, even if this list holds a tool of that name
  // again, which may be another tool; both start unchosen. A list emptied
  // on purpose (signed in again: no read since, `tool_list_read_at` NULL),
  // read inside the statement, holds no tool to measure by: its choices of
  // the tools the first read lists stay. Only a connection to a connector
  // has its list here and in `connection_tools`, and only a list read whole
  // gets here: one that failed, even in part, threw above.
  const choicesUnlisted = sql`${connectionToolChoices.connectionId} = ${connection.id} AND EXISTS (SELECT 1 FROM ${connections} WHERE ${connections.id} = ${connection.id} AND ${connections.serverKind} = 'connector' AND (${connectionToolChoices.tool} NOT IN (SELECT "listed"."value" FROM json_each(${JSON.stringify(tools.map(({ name }) => name))}) AS "listed") OR (${connections.toolListReadAt} IS NOT NULL AND ${connectionToolChoices.tool} NOT IN (SELECT ${connectionTools.name} FROM ${connectionTools} WHERE ${connectionTools.connectionId} = ${connection.id}))))`;
  const thisRead: ToolList = {
    tools,
    speaks: listed.speaks,
    readAt: new Date(now),
  };
  // A list this read didn't keep: another read kept its own first, and
  // what is callable is what that one kept and recorded, in the version
  // it was read in (both read at once, so they belong together); or the
  // connection changed since (signed in again, disconnected), and the
  // list serves this call alone.
  const notKept = async (): Promise<ToolList> => {
    const [[row], keptRows] = await db.batch([
      db
        .select({
          status: connections.status,
          updatedAt: connections.updatedAt,
          speaks: connections.toolListProtocolVersion,
          readAt: connections.toolListReadAt,
        })
        .from(connections)
        .where(eq(connections.id, connection.id)),
      db
        .select()
        .from(connectionTools)
        .where(eq(connectionTools.connectionId, connection.id)),
    ]);
    return row?.status === "active" &&
      row.updatedAt.getTime() === connection.updatedAt.getTime() &&
      row.speaks !== null &&
      row.readAt !== null
      ? {
          tools: keptRows.map(keptTool),
          speaks: row.speaks,
          readAt: row.readAt,
        }
      : thisRead;
  };
  // An unchanged list is kept as it is, only its freshness moved, while no
  // choice names a tool outside it (`choicesUnlisted`), checked in the same
  // statement. One that does (left from before a release that cleared
  // them, or left as signing in again emptied the list a server that lists
  // nothing reads into again) is cleared, and recorded, as a changed list's
  // are, below; so is any this statement didn't keep, which there keeps
  // nothing either when another read kept its list first. So a choice left
  // over is cleared at its connection's next kept read, by the same rule,
  // with no migration to find it first; but for a connection signed in
  // again before any such read: that empties the list kept on purpose and
  // keeps choices by name, so one whose tool the first read lists again
  // stays. Accepted, as it needs a choice left from before this rule, a
  // Write is always held for its person, and a Read is checked against
  // the tool as listed now at every call.
  const kept = await keptTools(env.DB, connection.id);
  if (
    kept.toSorted(byName).map(toolJson).join("\n") ===
    tools.toSorted(byName).map(toolJson).join("\n")
  ) {
    const moved = await readKept(
      sql`${asAsked} AND NOT EXISTS (SELECT 1 FROM ${connectionToolChoices} WHERE ${choicesUnlisted})`
    ).returning({ id: connections.id });
    if (moved.length > 0) {
      return thisRead;
    }
  }
  const rows = tools.map(
    (tool) =>
      sql`(${connection.id}, ${tool.name}, ${tool.description}, ${JSON.stringify(tool.inputSchema)}, ${tool.outputSchema === undefined ? null : JSON.stringify(tool.outputSchema)}, ${JSON.stringify(tool.annotations)})`
  );
  const inserts = [];
  for (let start = 0; start < rows.length; start += toolsPerInsert) {
    inserts.push(
      db
        .insert(connectionTools)
        .select(
          sql`SELECT * FROM (VALUES ${sql.join(rows.slice(start, start + toolsPerInsert), sql`, `)}) WHERE ${asAsked}`
        )
    );
  }
  const writes = [
    // First: it measures by the list kept until now, which the next two
    // replace, and by `asAsked`, which keeping the read moves.
    db
      .delete(connectionToolChoices)
      .where(sql`${choicesUnlisted} AND ${asAsked}`),
    db
      .delete(connectionTools)
      .where(and(eq(connectionTools.connectionId, connection.id), asAsked)),
    ...inserts,
    readKept(asAsked),
  ] as const;
  // Recorded once, exactly when the list it read is kept: a first read
  // too, as every tool it adds is callable from then on, and an unchanged
  // list whose read clears choices. The choices it clears are counted
  // before they are, in the same transaction.
  const [recorded] = await recordEventsIf(env, [
    {
      entry: connectionEvent(null, "connector.tools.changed", connection.id, {
        connector: connection.server,
        first: connection.toolListReadAt === null,
        ...listChanges(kept, tools, connection.scope),
      }),
      from: connections,
      where: asAsked,
      counted: {
        choicesCleared: sql`SELECT count(*) FROM ${connectionToolChoices} WHERE ${choicesUnlisted}`,
      },
      writes,
    },
  ]);
  return recorded === true ? thisRead : await notKept();
};

/**
 * `connection`'s tools as its server lists them now (`currentList`).
 * Throws as it does.
 */
export const currentTools = async (
  env: Env,
  connection: Connection
): Promise<ConnectorTool[]> => {
  const { tools } = await currentList(env, connection);
  return tools;
};

/**
 * Marks `connectionId`'s tool list stale, as long as it is still the one
 * read at `readAt`: its server no longer speaks the version it was read
 * in, and the list is read again, in the one it speaks now, at the next
 * need. A list read since, in whatever version, stays as it is.
 */
const staleUnlessReadSince = async (
  db: D1Database,
  connectionId: string,
  readAt: Date
): Promise<void> => {
  await drizzle(db)
    .update(connections)
    .set({ toolListFreshUntil: null })
    .where(
      and(
        eq(connections.id, connectionId),
        eq(connections.toolListReadAt, readAt)
      )
    );
};

/** The names of the tools an admin blocked on connector `connectorId`. */
export const blockedToolsOf = async (
  db: D1Database,
  connectorId: string
): Promise<Set<string>> => {
  const rows = await drizzle(db)
    .select({ name: connectorBlockedTools.name })
    .from(connectorBlockedTools)
    .where(eq(connectorBlockedTools.connectorId, connectorId));
  return new Set(rows.map(({ name }) => name));
};

/**
 * `connection`'s tools as its server lists them now (`currentTools`),
 * but those an admin blocked on its connector: what it offers.
 */
export const offeredTools = async (
  env: Env,
  connection: Connection
): Promise<ConnectorTool[]> => {
  const [tools, blocked] = await Promise.all([
    currentTools(env, connection),
    blockedToolsOf(env.DB, connection.server),
  ]);
  return tools.filter(({ name }) => !blocked.has(name));
};

/**
 * Reads and keeps `connection`'s tool list as its server lists it now,
 * if it can: a failure is logged, and the list is read at the next need.
 */
const readToolList = async (
  env: Env,
  connection: Connection
): Promise<void> => {
  try {
    await currentTools(env, connection);
  } catch (error) {
    log.warn("connections.tool_list_unread", {
      connectionId: connection.id,
      ...errorFields(error),
    });
  }
};

/** Whether no read of a list after an answer started in the last `laterReadGapMs`. */
const readGapPassed = (now: number): SQL | undefined =>
  or(
    isNull(connections.toolListTriedAt),
    lte(connections.toolListTriedAt, new Date(now - laterReadGapMs))
  );

/**
 * Reads `connection`'s tool list if no read after an answer started in
 * the last `laterReadGapMs`: the read it marks started is the only one,
 * however many asks see the list stale at once, and one that fails isn't
 * tried again until the gap has passed. None, and no mark, for one whose
 * connector is at an address the release no longer names (`offAddress`).
 */
const readOnceLater = async (
  env: Env,
  connection: Connection,
  now: number
): Promise<void> => {
  let started: { id: string }[];
  try {
    const off = await offAddress(env.DB, [connection.server]);
    if (off.size > 0) {
      return;
    }
    started = await drizzle(env.DB)
      .update(connections)
      .set({ toolListTriedAt: new Date(now) })
      .where(
        and(
          eq(connections.id, connection.id),
          eq(connections.status, "active"),
          eq(connections.updatedAt, connection.updatedAt),
          or(
            isNull(connections.toolListFreshUntil),
            lte(connections.toolListFreshUntil, new Date(now))
          ),
          readGapPassed(now)
        )
      )
      .returning({ id: connections.id });
  } catch (error) {
    log.warn("connections.tool_list_unread", {
      connectionId: connection.id,
      ...errorFields(error),
    });
    return;
  }
  if (started.length > 0) {
    await readToolList(env, connection);
  }
};

/**
 * Reads an active `connection`'s tool list again after an answer
 * (`later`), when it is stale or was never read, for the next ask to see:
 * one read at a time, and none for a while after one (`readOnceLater`).
 * Freshness stays as it was, so a list that can't be read is still read
 * live where a call or a request needs it, and says why it can't be.
 */
const refreshLater = (
  env: Env,
  connection: Connection,
  later: (work: Promise<unknown>) => void
): void => {
  const now = Date.now();
  if (
    connection.status === "active" &&
    (connection.toolListFreshUntil?.getTime() ?? 0) <= now &&
    (connection.toolListTriedAt?.getTime() ?? 0) <= now - laterReadGapMs
  ) {
    later(readOnceLater(env, connection, now));
  }
};

/**
 * Loads `connection`'s list while someone waits for it, unless one read of
 * it started in the last while (`refreshLater`, which keeps that gap). It
 * ends with the read, worked or not, which goes on (`later`) when whoever
 * waits leaves.
 */
export const loadList = async (
  env: Env,
  connection: Connection,
  later: (work: Promise<unknown>) => void
): Promise<void> => {
  const reads: Promise<unknown>[] = [];
  refreshLater(env, connection, (read) => {
    later(read);
    reads.push(read);
  });
  await Promise.all(reads);
};

/**
 * `connection`'s tools as kept, answered at once, so no server holds up a
 * search, but those an admin blocked on its connector; a list stale or
 * never read is read again after (`later`). `connect.connection_inactive`
 * for one whose connector is at an address the release no longer names
 * (`offAddress`): it is to be connected again.
 */
export const keptToolsNow = async (
  env: Env,
  connection: Connection,
  later: (work: Promise<unknown>) => void
): Promise<ConnectorTool[]> => {
  const off = await offAddress(env.DB, [connection.server]);
  if (off.size > 0) {
    throw connectErrors.create("connect.connection_inactive");
  }
  refreshLater(env, connection, later);
  const [tools, blocked] = await Promise.all([
    keptTools(env.DB, connection.id),
    blockedToolsOf(env.DB, connection.server),
  ]);
  return tools.filter(({ name }) => !blocked.has(name));
};

/**
 * The tools each connection to a connector in `request` offers to ask
 * for, by its ID: those of its list as kept that the rules class (tools
 * Grasp never runs are left out), answered at once, so no server holds
 * up what a chat is offered. A list gone stale, or never read (its read
 * at connecting failed), is read again after the answer (`later`), for
 * the next ask to see what its server lists now. Any other connection, an
 * inactive one, one whose connector is at an address the release no
 * longer names (`offAddress`) or an unknown ID is left out.
 */
export const offeredConnectorTools = async (
  env: Env,
  request: unknown,
  later: (work: Promise<unknown>) => void
): Promise<Record<string, string[]>> => {
  const ids = connectErrors.parse(
    "connect.invalid",
    connectionOwnersSchema,
    request
  );
  if (ids.length === 0) {
    return {};
  }
  // By ID alone: D1 binds at most 100 to a statement, as many as `ids`.
  const found = await drizzle(env.DB)
    .select()
    .from(connections)
    .where(inArray(connections.id, ids));
  const active = found.filter(
    ({ serverKind, status }) =>
      serverKind === "connector" && status === "active"
  );
  const off = await offAddress(
    env.DB,
    active.map(({ server }) => server)
  );
  const rows = active.filter(({ server }) => !off.has(server));
  const kept = await keptToolClasses(env.DB, rows);
  for (const row of rows) {
    refreshLater(env, row, later);
  }
  return Object.fromEntries(
    rows.map((row) => [row.id, Object.keys(kept.get(row.id) ?? {})])
  );
};

/**
 * Reads and keeps the tool list of `connectionId` as it is connected, or
 * connected again, when it is a connection to a connector: what it offers
 * to ask for is then known before anyone calls it. A list that can't be
 * read now is read again at the next ask. Awaited by the sign-in, so what
 * the person just connected is offered at once.
 */
export const keepToolList = async (
  env: Env,
  connectionId: string
): Promise<void> => {
  let connection: Connection | undefined;
  try {
    connection = await drizzle(env.DB)
      .select()
      .from(connections)
      .where(eq(connections.id, connectionId))
      .get();
  } catch (error) {
    log.warn("connections.tool_list_unread", {
      connectionId,
      ...errorFields(error),
    });
    return;
  }
  if (
    connection?.serverKind === "connector" &&
    connection.status === "active"
  ) {
    await readToolList(env, connection);
  }
};

/**
 * The classes of connection `connectionId`'s tools by the rules, from its
 * server's list as it is now: none for a connection that isn't an active
 * one to a connector. Throws `connect.server_unavailable` when the list
 * can't be read, and `connect.connection_inactive` for an active one whose
 * built-in's row is at an address this release's entry no longer names
 * (`currentList`): it must be connected again first.
 */
export const connectorToolClasses = async (
  env: Env,
  connectionId: unknown
): Promise<Record<string, Exclude<ToolClass, "never">>> => {
  const id = connectionIdSchema.safeParse(connectionId);
  const connection = id.success
    ? await drizzle(env.DB)
        .select()
        .from(connections)
        .where(eq(connections.id, id.data))
        .get()
    : undefined;
  if (
    connection?.serverKind !== "connector" ||
    connection.status !== "active"
  ) {
    return {};
  }
  return classesOf(await offeredTools(env, connection), connection.scope);
};

/** Whether `toolClass` only reads. */
const reads = (toolClass: ToolClass): boolean =>
  toolClass === "read-own" ||
  toolClass === "read-company" ||
  toolClass === "read-others";

/** The input properties a tool's schema names at its top. */
const topPropertyNames = (inputSchema: Json): string[] => [
  ...new Set(topNames(inputSchema)),
];

/** `tools`' tool named exactly `name`, if any. */
const named = (
  tools: readonly ConnectorTool[],
  name: string
): ConnectorTool | undefined => tools.find((tool) => tool.name === name);

/** Refuses `action` (`connect.tool_blocked`) while an admin blocks it on `connectorId`. */
const requireUnblocked = async (
  db: D1Database,
  connectorId: string,
  action: string
): Promise<void> => {
  const blocked = await blockedToolsOf(db, connectorId);
  if (blocked.has(action)) {
    throw connectErrors.create("connect.tool_blocked");
  }
};

/**
 * The tool a call of `action` on `connection` names, as connect takes it
 * now, and how to reach it: a server that sends nothing but that tool's
 * call. Throws `connect.tool_blocked` for one an admin blocked on the
 * connector, `connect.never` for a tool Grasp never runs,
 * `connect.action_not_found` for one the server doesn't list now,
 * `connect.class_changed` when core let the call through as `checked`
 * (`CapabilityClaims.toolClass`) and the rules class it otherwise now, and
 * `connect.server_unavailable` when its list can't be read. `chosen`, the
 * call's choice for the tool (calls/tool-choices.ts `requireChosen`), is asked
 * right after the admin's block, the last word, and before the list is
 * read, so a tool nobody chose sends nothing either; asked again last, a
 * choice that changed since (Read set to Write, which its person confirms)
 * is `connect.class_changed`: the call was prepared under the first.
 */
export const connectorAction = async <Choice>(
  env: Env,
  connection: Connection,
  action: string,
  checked: ToolClass | undefined,
  chosen: () => Promise<Choice>
): Promise<{
  tool: McpTool;
  choice: Choice;
  open: () => Promise<Pick<McpServer, "call">>;
}> => {
  // Refused before its list is read: nothing goes out for it.
  const [, choice, admitted] = await allInOrder([
    requireUnblocked(env.DB, connection.server, action),
    chosen(),
    // The server its tool is read from, before it is: the call goes to that
    // server or nowhere, should a release move its connector meanwhile.
    connectorRow(env.DB, connection.server),
  ]);
  if (admitted === undefined) {
    throw connectErrors.create("connect.server_unavailable");
  }
  const list = await currentList(env, connection);
  const listed = named(list.tools, action);
  if (listed === undefined) {
    throw connectErrors.create("connect.action_not_found");
  }
  const { speaks, readAt } = list;
  const toolClass = classByRules(listed, connection.scope);
  if (toolClass === "never") {
    throw connectErrors.create("connect.never");
  }
  if (checked !== undefined && checked !== toolClass) {
    throw connectErrors.create("connect.class_changed");
  }
  const headers =
    paramHeadersOf(listed.inputSchema) ?? new Map<string, string>();
  const callName = mcpHeaderValue(action);
  return {
    tool: {
      name: action,
      readOnly: reads(toolClass),
      resourceField: undefined,
      inputProperties: topPropertyNames(listed.inputSchema),
      ...(isPaidConnectorTool(connection.server, action)
        ? { paid: true as const }
        : {}),
    },
    choice,
    open: async () => {
      const server = await serverFor(
        env,
        connection,
        (method, name) => method === "tools/call" && name === callName,
        admitted,
        speaks
      );
      return {
        call: async (name, input) => {
          // Checked again last, after its list and credential were read
          // and a write's key claimed: a tool blocked by then, set to
          // Never, or chosen otherwise than the call was prepared under
          // (held or not), gets nothing (calls/call.ts frees the key).
          // In turn, not at once: its choice, which goes with a disconnect
          // too, is the last thing read before the call goes out.
          await requireUnblocked(env.DB, connection.server, action);
          if ((await chosen()) !== choice) {
            throw connectErrors.create("connect.class_changed");
          }
          const sent: Record<string, string> = {};
          for (const [property, header] of headers) {
            const value = input[property];
            if (
              typeof value === "string" ||
              typeof value === "boolean" ||
              (typeof value === "number" && Number.isSafeInteger(value))
            ) {
              sent[`mcp-param-${header}`] = mcpHeaderValue(String(value));
            }
          }
          let result: McpToolResult;
          try {
            result = await server.call(name, input, sent);
          } catch (error) {
            if (!(error instanceof McpError) || error.version !== "changed") {
              throw error;
            }
            // Its server no longer speaks the version its tool was read
            // in: the call isn't tried in another, which could run it
            // otherwise than it was checked as, but its list is read
            // again at the next need. Refused before its tool was called,
            // nothing was done, and trying again works once the list is
            // read in what the server speaks now; a call that went out
            // may have run, and a 400 to it may be any refusal, a proxy's
            // as much as an older server's: calls/call.ts answers it as it does
            // any failure after sending (a side effect's outcome unknown,
            // its key spent; a read `connect.server_unavailable`).
            await staleUnlessReadSince(env.DB, connection.id, readAt);
            if (!error.unsent) {
              throw error;
            }
            throw connectErrors.create("connect.server_changed");
          } finally {
            // After the answer: nothing more goes in its session, whether
            // the call was answered or failed.
            waitUntil(server.close());
          }
          // What a server says of its own call is not taken: no items it
          // claims to have read, no word that it did nothing.
          return {
            ...result,
            provenance: [],
            notPerformed: false,
            effectAbsent: false,
            change: undefined,
          };
        },
      };
    },
  };
};

/** The contract a connection to connector `id` serves. */
export const connectorContractId = (id: string): string => `connector.${id}@1`;

/**
 * A server's `tool` as its contract has it on a connection of `scope`:
 * undefined for one Grasp never runs, or whose name or schemas can't be
 * served (served-schemas.ts).
 */
const servedAction = (
  tool: ConnectorTool,
  scope: Connection["scope"]
): ConnectorContractAction | undefined => {
  const toolClass = classByRules(tool, scope);
  const input = servedSchema(tool.inputSchema);
  const output =
    tool.outputSchema === undefined
      ? textAnswer
      : servedSchema(tool.outputSchema);
  return toolClass === "never" ||
    !actionNamePattern.test(tool.name) ||
    input === undefined ||
    output === undefined
    ? undefined
    : {
        tool: tool.name,
        readOnly: reads(toolClass),
        class: toolClass,
        input,
        output,
      };
};

/** One of a server's tools, as a workflow's builder is offered it. */
export interface ListedAction {
  name: string;
  description: string;
  readOnly: boolean;
  /** Its contract's action; undefined for one its contract leaves out. */
  served: ConnectorContractAction | undefined;
}

/**
 * The tools `connection`'s server lists, as kept (`keptToolsNow`), but
 * those Grasp never runs.
 */
export const listedActions = async (
  env: Env,
  connection: Connection,
  later: (work: Promise<unknown>) => void
): Promise<ListedAction[]> => {
  const tools = await keptToolsNow(env, connection, later);
  return tools.flatMap((tool) => {
    const toolClass = classByRules(tool, connection.scope);
    return toolClass === "never"
      ? []
      : [
          {
            name: tool.name,
            description: tool.description ?? "",
            readOnly: reads(toolClass),
            served: servedAction(tool, connection.scope),
          },
        ];
  });
};

/**
 * `connection`'s contract, its tools as its server lists them now, each
 * with its class by the rules and its schemas as served
 * (served-schemas.ts). A tool Grasp never runs, or whose schemas can't be
 * served, isn't in it. Throws `connect.contract_not_found` when no tool
 * is, and `connect.server_unavailable` when the list can't be read.
 */
export const connectorContract = async (
  env: Env,
  connection: Connection
): Promise<ConnectorContract> => {
  const tools = await offeredTools(env, connection);
  const actions: Record<string, ConnectorContractAction> = Object.fromEntries(
    tools.flatMap((tool) => {
      const action = servedAction(tool, connection.scope);
      return action === undefined ? [] : [[tool.name, action]];
    })
  );
  if (Object.keys(actions).length === 0) {
    throw connectErrors.create("connect.contract_not_found");
  }
  return { contract: connectorContractId(connection.server), actions };
};

/**
 * What core needs of `action` before a chat's agent calls it: whether it
 * reads, by the rules, its input's properties, and whether a read reads
 * mail, by the rules, from its name and the name its server was added
 * under, and whether it is paid.
 */
export const connectorActionShape = async (
  env: Env,
  connection: Connection,
  action: string
): Promise<ActionShape> => {
  const listed = named(await offeredTools(env, connection), action);
  const toolClass =
    listed === undefined ? "never" : classByRules(listed, connection.scope);
  if (listed === undefined || toolClass === "never") {
    throw connectErrors.create("connect.action_not_found");
  }
  const readOnly = reads(toolClass);
  const manifest = readOnly
    ? await manifestOf(env.DB, connection.server)
    : undefined;
  return {
    readOnly,
    ...(isPaidConnectorTool(connection.server, action)
      ? { paid: true as const }
      : {}),
    inputs: topPropertyNames(listed.inputSchema),
    provider: connection.provider,
    ...(readOnly && readsMailByRules(listed.name, manifest?.title ?? "")
      ? { mail: true as const }
      : {}),
  };
};

/** Connector `id`, or `connect.catalog_entry_not_found` when there's none. */
export const requireConnector = async (env: Env, id: string): Promise<void> => {
  if ((await connectorRow(env.DB, id)) === undefined) {
    throw connectErrors.create("connect.catalog_entry_not_found");
  }
};

/** Connector `id`'s active connections. */
const activeOf = (id: string): SQL | undefined =>
  and(
    eq(connections.server, id),
    eq(connections.serverKind, "connector"),
    eq(connections.status, "active")
  );

/**
 * Those of them admin `userId` may have a list loaded through: the shared
 * ones and their own. A person's own connection is used only acting for
 * them (`connections`), so another member's is left for them to be read
 * through.
 */
const loadableOf = (id: string, userId: string): SQL | undefined =>
  and(
    activeOf(id),
    or(eq(connections.scope, "shared"), eq(connections.ownerUserId, userId))
  );

/**
 * Loads one of connector `id`'s lists for admin `userId` while none was
 * read: through the connection tried longest ago, so one that keeps
 * failing never keeps the next from its turn. It is picked and marked
 * tried in one statement, so of two loads at once the second takes the
 * next connection, never the one the first is still reading. None is read
 * where each was tried in the last while (`laterReadGapMs`).
 */
const loadAnyList = async (
  env: Env,
  id: string,
  userId: string
): Promise<void> => {
  const db = drizzle(env.DB);
  const now = Date.now();
  const read = db
    .select({ id: connections.id })
    .from(connections)
    .where(and(activeOf(id), isNotNull(connections.toolListReadAt)));
  // SQLite sorts null first: one never tried goes before any tried.
  const next = db
    .select({ id: connections.id })
    .from(connections)
    .where(
      and(
        loadableOf(id, userId),
        isNull(connections.toolListReadAt),
        readGapPassed(now),
        notExists(read)
      )
    )
    .orderBy(asc(connections.toolListTriedAt), asc(connections.id))
    .limit(1);
  const [claimed] = await db
    .update(connections)
    .set({ toolListTriedAt: new Date(now) })
    .where(inArray(connections.id, next))
    .returning();
  if (claimed !== undefined) {
    await readToolList(env, claimed);
  }
};

/**
 * Connector `id`'s tools as `connectorTools` answers them, read in one
 * batch for admin `userId`.
 */
const connectorToolsNow = async (
  env: Env,
  id: string,
  userId: string,
  off: boolean
): Promise<ConnectorTools> => {
  const db = drizzle(env.DB);
  // One row a name, as the list read last holds it. Everyone's names are
  // ranked, but descriptions and schemas read only for the rows shown.
  const newest = db
    .select({
      connectionId: connectionTools.connectionId,
      name: connectionTools.name,
      rank: sql<number>`ROW_NUMBER() OVER (PARTITION BY ${connectionTools.name} ORDER BY ${connections.toolListReadAt} DESC)`.as(
        "rank"
      ),
    })
    .from(connectionTools)
    .innerJoin(connections, eq(connections.id, connectionTools.connectionId))
    .where(activeOf(id))
    .as("newest");
  const [rows, blockedRows, [first], [tried]] = await db.batch([
    db
      .select({
        name: connectionTools.name,
        description: connectionTools.description,
        inputSchema: connectionTools.inputSchema,
        annotations: connectionTools.annotations,
      })
      .from(newest)
      .innerJoin(
        connectionTools,
        and(
          eq(connectionTools.connectionId, newest.connectionId),
          eq(connectionTools.name, newest.name)
        )
      )
      .where(eq(newest.rank, 1)),
    db
      .select({ name: connectorBlockedTools.name })
      .from(connectorBlockedTools)
      .where(eq(connectorBlockedTools.connectorId, id)),
    // One whose list was read, if any was.
    db
      .select({ readAt: connections.toolListReadAt })
      .from(connections)
      .where(activeOf(id))
      .orderBy(desc(connections.toolListReadAt))
      .limit(1),
    // Whether one was tried: then loading failed, whichever is next.
    db
      .select({ id: connections.id })
      .from(connections)
      .where(
        and(loadableOf(id, userId), isNotNull(connections.toolListTriedAt))
      )
      .limit(1),
  ]);
  let lists: ConnectorTools["lists"] =
    tried === undefined ? "unread" : "failed";
  // At an address the release no longer names, no connection is one to
  // read a list through, and none read there is shown.
  if (first === undefined || off) {
    lists = "unconnected";
  } else if (first.readAt !== null) {
    lists = "read";
  }
  const blocked = new Set(blockedRows.map(({ name }) => name));
  const listed = new Map(off ? [] : rows.map((row) => [row.name, row]));
  const tools = [...new Set([...listed.keys(), ...blocked])]
    .toSorted()
    .map((name) => {
      const tool = listed.get(name);
      return {
        name,
        description: tool?.description ?? null,
        class:
          tool === undefined
            ? null
            : classByRules(
                {
                  name,
                  inputSchema: storedSchema(tool.inputSchema),
                  annotations: tool.annotations,
                },
                "shared"
              ),
        blocked: blocked.has(name),
        ...(isPaidConnectorTool(id, name) ? { paid: true as const } : {}),
      };
    });
  return { lists, tools };
};

/**
 * A connector's tools for an admin (`ConnectApi.connectorTools`): each
 * tool its active connections' lists hold as last read, by name, as the
 * list read last holds it, with its class by the rules on a shared
 * connection; each name an admin blocked, held or not; and how those
 * lists stand (`lists`). Asked to `load` while none was read (each read at
 * connecting failed), it loads one first (`loadAnyList`), as one is
 * enough for the block view to show.
 */
export const connectorTools = async (
  env: Env,
  request: unknown,
  later: (work: Promise<unknown>) => void
): Promise<ConnectorTools> => {
  const { person, connector, load } = connectionErrors.parse(
    "connection.invalid",
    connectorToolsRequestSchema,
    request
  );
  if (!isAdmin(person.role)) {
    throw roleErrors.create("role.forbidden");
  }
  // A built-in has its row only once someone connects it: until then it
  // has no connections, and so no tools, to show.
  if (builtIn(connector) === undefined) {
    await requireConnector(env, connector);
  }
  const offIds = await offAddress(env.DB, [connector]);
  const off = offIds.size > 0;
  const answer = await connectorToolsNow(env, connector, person.userId, off);
  // None is loaded at an address the release no longer names.
  if (load !== true || answer.lists === "read" || off) {
    return answer;
  }
  // It goes on when whoever waits for it leaves.
  const loading = loadAnyList(env, connector, person.userId);
  later(loading);
  await loading;
  return await connectorToolsNow(env, connector, person.userId, off);
};
