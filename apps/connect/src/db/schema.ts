import { auditRejectReasons } from "@grasp-os/shared/audit";
import { connectorVersionStatuses } from "@grasp-os/shared/connect";
/**
 * Connect D1 schema: the connection registry, OAuth and Composio flows under
 * way, the connections' sealed tokens, the stored answers of side effects, the side
 * effects held for their person, the audit outbox, the old and new values
 * of what side effects changed, and where connect
 * listens for events and the events it read.
 */
import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

const timestamp = (name: string) => integer(name, { mode: "timestamp_ms" });

/**
 * A read of an account's groups under way (reader-groups.ts): when it
 * started, the account and the address it reads for, the groups found so
 * far, the members still to ask, and the next page of the first of them;
 * and how many of its turns in a row its vendor rate limited
 * (`throttled`), and when it is due again after the last of them
 * (`retryAt`, epoch milliseconds; null when it isn't waiting).
 */
export interface ReaderGroupsReading {
  startedAt: number;
  account: string;
  address: string | null;
  found: string[];
  pending: string[];
  page: string | null;
  throttled: number;
  retryAt: number | null;
}

/**
 * One connection to an outside system, and the MCP server that carries out
 * its actions: a native connector of ours (`server` names it), a connector
 * made from an MCP server's URL (`server` and `provider` are its ID in
 * `connectors`), or a Composio server scoped to one toolkit (`server` is
 * its HTTPS URL).
 *
 * A personal connection is one person's own account: only calls acting for
 * `owner_user_id` may use it. A shared one (a service account or an
 * admin-consented app) has no owner; permissions decide who uses it.
 */
export const connections = sqliteTable(
  "connections",
  {
    id: text().primaryKey(),
    /** The outside system, such as `microsoft` or `hubspot`. */
    provider: text().notNull(),
    scope: text({ enum: ["personal", "shared"] }).notNull(),
    ownerUserId: text("owner_user_id"),
    /** Only an active connection takes calls. */
    status: text({
      enum: ["active", "needs_reauth", "disconnected"],
    }).notNull(),
    serverKind: text("server_kind", {
      enum: ["native", "composio", "connector"],
    }).notNull(),
    server: text().notNull(),
    /**
     * For a shared connection reached through the company network, the
     * one address its requests go to, as an origin (company-network.ts).
     * The address its key is sealed with is what routes them; this is
     * what is shown of it.
     */
    companyNetwork: text("company_network"),
    /**
     * For an OAuth connection: the organization's tenant at the provider,
     * the account in it (its stable subject, such as an Entra object ID)
     * and its name for people (an email address), and who connected it.
     */
    tenant: text(),
    accountId: text("account_id"),
    accountName: text("account_name"),
    /**
     * The account's own email address, as the provider's ID token said
     * (`email`): for Microsoft 365 the primary address it sends from,
     * which may differ from its sign-in name. Core records it with the
     * mail a workflow run sends through the connection.
     */
    accountEmail: text("account_email"),
    /**
     * The account's address as its provider confirmed it, when connected
     * and again at each renewal (providers.ts `confirmAddress`), for the
     * providers whose reader lists name accounts by address (Google's);
     * null when the last renewal confirmed none, and for every other
     * provider. What core counts a person in a copied reader list by
     * (`personalAccounts`).
     */
    verifiedEmail: text("verified_email"),
    /**
     * When the provider last confirmed `verified_email`: when connected,
     * or at the last renewal that confirmed it. Core counts the address
     * only while this is recent (`readerProofMaxAgeMs`), so an address an
     * idle connection or one needing reconnecting holds stops counting.
     */
    verifiedEmailAt: timestamp("verified_email_at"),
    /**
     * The addresses `verified_email` held before a renewal or reconnect
     * replaced or cleared it (`pastAddressesAfter`), kept until its
     * person's erasure, which forgets the reader tokens of each (core's
     * person-erasure.ts `identity`). Nothing reads them for access: a past
     * address proves nothing.
     */
    pastVerifiedEmails: text("past_verified_emails", { mode: "json" }).$type<
      string[]
    >(),
    /**
     * The groups the account is in at the provider, nested ones included,
     * as the last whole read with its own token said (reader-groups.ts),
     * for the providers whose reader lists name groups: null until one
     * was. What core counts a person in a list's group by
     * (`personalAccounts`), only while `reader_groups_at` is recent.
     */
    readerGroups: text("reader_groups", { mode: "json" }).$type<string[]>(),
    /** When a whole read last said `reader_groups`. */
    readerGroupsAt: timestamp("reader_groups_at"),
    /**
     * When a turn of a read of the account's groups was last taken, whole
     * or not: one is due again only once the connection's access token was
     * minted after it, or while a read is under way and not waiting out
     * its vendor's rate limit (reader-groups.ts).
     */
    readerGroupsTriedAt: timestamp("reader_groups_tried_at"),
    /**
     * A read of the account's groups under way, as its last turn left it:
     * the groups found so far, which count for nothing until it is whole,
     * and the members still to ask. Null when none is.
     */
    readerGroupsReading: text("reader_groups_reading", {
      mode: "json",
    }).$type<ReaderGroupsReading>(),
    /**
     * The other addresses the account's mailbox receives mail at (its
     * primary address and SMTP aliases), as its provider said when it was
     * connected (account-addresses.ts); null when never read.
     */
    accountAddresses: text("account_addresses", { mode: "json" }).$type<
      string[]
    >(),
    /**
     * The addresses the account may send as, besides those it receives
     * at (Google's verified send-as addresses), as its provider said when
     * it was connected (account-addresses.ts); null when never read.
     */
    accountSenders: text("account_senders", { mode: "json" }).$type<string[]>(),
    /**
     * For a shared connection whose places an admin picks: one up with
     * each save that changed them (sync.ts `pickSyncPlaces`), so core
     * hides what a save un-picked only for a save newer than the last it
     * hid for (brain-sync.ts `hideUnpickedPlaces`). Null before the first.
     */
    syncPicksVersion: integer("sync_picks_version"),
    connectedBy: text("connected_by"),
    /**
     * No longer read or written: the MCP server Composio's legacy API made
     * for a Composio connection, before sessions. Migration 0044 cleared
     * it and asked those connections to be connected again; the column is
     * dropped in the next release (expand, then contract).
     */
    composioServerId: text("composio_server_id"),
    /**
     * For a Composio connection: the session and the auth config Composio
     * made for it, which disconnecting deletes with its account, and the
     * tools the admin allowed, as a JSON array of names, or of rules
     * saying which tools only read and which input property names a
     * tool's resource (`ComposioToolRule`). A call of any other tool is
     * refused, and a Composio connection without them takes no calls.
     */
    composioSessionId: text("composio_session_id"),
    composioAuthConfigId: text("composio_auth_config_id"),
    /**
     * How a Composio connection was made, and so which consent the admin
     * gave: signing in with Composio's app (`managed`), or with a key they
     * typed in (`key`). Null where it wasn't recorded.
     */
    composioAuth: text("composio_auth", { enum: ["managed", "key"] }),
    tools: text(),
    /**
     * Sends of a tool list to Composio, counted: the count goes up before
     * each send (src/composio-connections.ts `sendTools`), so a send a
     * crash cuts short is still counted.
     */
    toolsSentSeq: integer("tools_sent_seq").notNull().default(0),
    /**
     * The send after which Composio was seen to match `tools`. Out of sync
     * while below `tools_sent_seq`: connect's clock reconciles it.
     */
    toolsSettledSeq: integer("tools_settled_seq").notNull().default(0),
    /** Reconciles that failed in a row since Composio last matched. */
    toolsSyncFailures: integer("tools_sync_failures").notNull().default(0),
    /**
     * Not before when connect's clock reconciles it again: after a failure,
     * backing off as failures add up, or while a send Composio didn't
     * answer may still land there; null for one not yet tried.
     */
    toolsSyncRetryAt: timestamp("tools_sync_retry_at"),
    /**
     * For a connection to a connector made from a URL: when its server's
     * tool list was last read (`connection_tools`), and until when that
     * read is fresh, as the server's `ttlMs` said, a minute at least and
     * an hour at most. Null until the first read.
     */
    toolListReadAt: timestamp("tool_list_read_at"),
    toolListFreshUntil: timestamp("tool_list_fresh_until"),
    /**
     * The MCP protocol version the server answered that read in, which
     * its calls speak alone: a list kept without one is stale.
     */
    toolListProtocolVersion: text("tool_list_protocol_version"),
    /**
     * When connect last started reading that list after an answer, as it
     * does for a stale one, whether the read worked or not: the next such
     * read waits a while (mcp-connectors.ts `refreshLater`). Null until
     * the first.
     */
    toolListTriedAt: timestamp("tool_list_tried_at"),
    createdAt: timestamp("created_at").notNull(),
    updatedAt: timestamp("updated_at").notNull(),
  },
  (table) => [
    check(
      "connections_owner_check",
      sql`(${table.scope} = 'personal') = (${table.ownerUserId} IS NOT NULL)`
    ),
    // One live connection per account at a provider: two would share one
    // grant, and disconnecting either (which revokes it) would end both.
    uniqueIndex("connections_account_idx")
      .on(table.provider, table.accountId)
      .where(
        sql`${table.accountId} IS NOT NULL AND ${table.status} <> 'disconnected'`
      ),
    // One live key connection per toolkit (composio-connections.ts
    // `serveAndStore`): of two connects at once, the second fails whole.
    uniqueIndex("connections_key_toolkit_idx")
      .on(table.provider)
      .where(
        sql`${table.composioAuth} = 'key' AND ${table.status} <> 'disconnected'`
      ),
    // Offboarding disconnects a removed person's personal connections.
    index("connections_owner_user_id_idx").on(table.ownerUserId),
  ]
);

/**
 * A connector's version: the one ES module core built for it (the
 * compiler's `connector` target), and the manifest connect read by loading
 * that module in an isolate of its own that reaches nothing, never one it
 * was handed. `id` names the build as `releaseNamed` names a release's:
 * `name+<hash>`, the hash the first 16 hex digits of its code's SHA-256.
 * Never changed once written: migration 0056's triggers refuse an update
 * of its code, manifest, hash, connector or number, a second row of its ID
 * or of a client version's number (an `INSERT OR REPLACE` too), a client
 * version written as anything but proposed, and deleting a client's
 * version. Its triggers and `client_connectors`' keep each other's rules
 * too (a live version stays approved): a rebuild of either table drops
 * the triggers on it, and the migration that rebuilds it creates them
 * again.
 *
 * A connector made from a URL (GRA-2325) has one version, which the
 * platform generated (`provenance`), with no number or status: its source
 * is exactly `mcpConnectorSource` of its manifest's own fields, which
 * connect checks as it writes the row (src/mcp-connectors.ts
 * `addConnector`), and its admin added it in one act.
 *
 * A client's connector (`client_connectors`, GRA-2455) has a version for
 * each its builders proposed, numbered from 1 per connector, with the
 * SHA-256 of its code, which connect computed, and no source: the draft in
 * core keeps that. What an admin approves is what the code declares, the
 * manifest kept here, and the only manifest its tools and its egress are
 * ever held to: its code is never asked for it again. Approving one makes
 * it its connector's live version (`client_connectors.live_version`),
 * which is not stored here. Its status says only what an admin decided
 * last: `proposed`, waiting and never approved; `approved`, approved, last
 * by `approved_by` (superseded is approved and not live); `withdrawn`, not
 * live and not waiting for approval, which an admin may still approve
 * again. Whether it runs is the live pointer alone.
 */
export const connectorVersions = sqliteTable(
  "connector_versions",
  {
    id: text().primaryKey(),
    connector: text().notNull(),
    /** A URL-made connector's generated source; none for a client's. */
    source: text(),
    code: text().notNull(),
    /** The manifest its code makes, as connect read and checked it. */
    manifest: text({ mode: "json" }).$type<unknown>().notNull(),
    /** What built it, from what, with which compiler. */
    provenance: text({ mode: "json" })
      .$type<
        | { generatedBy: "platform"; from: "url"; compiler: string }
        | { from: "client"; compiler: string }
      >()
      .notNull(),
    /** A client version's number among its connector's, from 1. */
    number: integer(),
    /** A client version's state; null for a URL-made connector's. */
    status: text({ enum: connectorVersionStatuses }),
    /** A client version's code's SHA-256, in hex, as connect computed it. */
    codeSha256: text("code_sha256"),
    /** The admin who approved it, and when: kept once it is withdrawn. */
    approvedBy: text("approved_by"),
    approvedAt: timestamp("approved_at"),
    /** The admin whose URL it was generated from, or who proposed it. */
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at").notNull(),
  },
  // The CHECKs name bare columns, as SQLite reads them in the table's own
  // definition: drizzle-kit copies them into a rebuild as written.
  (table) => [
    // A client version has a number, a status and a hash and no source;
    // a URL-made one, a source and none of those.
    check(
      "connector_versions_kind_check",
      sql`(number IS NULL) = (status IS NULL) AND (number IS NULL) = (code_sha256 IS NULL) AND (number IS NULL) = (source IS NOT NULL)`
    ),
    // A client version's status is one of its three.
    check(
      "connector_versions_status_check",
      sql`status IN ('proposed', 'approved', 'withdrawn')`
    ),
    // An approved version names who approved it; a proposed one, nobody.
    check(
      "connector_versions_approval_check",
      sql`(approved_by IS NULL) = (approved_at IS NULL) AND CASE status WHEN 'approved' THEN approved_by IS NOT NULL WHEN 'proposed' THEN approved_by IS NULL ELSE 1 END`
    ),
    // A connector's versions, and the next number taken in the insert
    // itself: two proposals at once can't take the same one.
    uniqueIndex("connector_versions_number_idx").on(
      table.connector,
      table.number
    ),
  ]
);

/**
 * A connector a client builds in Grasp (GRA-1378), by the ID core made
 * for its draft (`clientConnectorIdSchema`), written as its first version
 * is proposed. Its title is its versions' manifests', never kept here; who
 * made it and when are its first version's. Migration 0056's triggers
 * write it once, with no live version at revision 0 (no second row of its
 * ID, an `INSERT OR REPLACE` too), never change its ID or delete it, and
 * move its live pointer only as its revision moves, by one: by an
 * approval or a withdrawal, each audited. Its triggers and
 * `connector_versions`' keep each other's rules too (a live version stays
 * approved): a rebuild of either table drops the triggers on it, and the
 * migration that rebuilds it creates them again.
 */
export const clientConnectors = sqliteTable("client_connectors", {
  id: text().primaryKey(),
  /**
   * The version an admin approved last, which its connections run
   * (src/connector-lookup.ts); none until one is approved, and none again
   * once the live one is withdrawn. Only ever an approved version of this
   * connector: migration 0056's triggers refuse a pointer to any other,
   * and a status other than approved for the version it points to.
   */
  liveVersion: text("live_version").references(() => connectorVersions.id),
  /**
   * How many approvals and withdrawals it has had. An act names the
   * revision its page showed, and is made only at that one: one the
   * connector moved on from since is stale.
   */
  revision: integer().notNull().default(0),
});

/**
 * A connector's state: how connect signs in to its server, learned there,
 * and the client it signs in as. What the connector is comes from its
 * manifest: a URL-made one's version (`version`, `connector_versions`), a
 * built-in's in the release (connect's src/connector-providers.ts
 * `manifestOf`). Never edited: another URL is another connector
 * (src/mcp-connectors.ts).
 *
 * `url`, `auth` and `header` name the server and the way in whose sign-in
 * the row holds: a server that signs in with OAuth (`auth = 'oauth'`) has
 * the authorization server its metadata named (`issuer`), that server's
 * endpoints as its own metadata gave them, and the client connect
 * registered there or the admin entered, bound to that issuer:
 * `client_secret` sealed for this connector and issuer, and null for a
 * public client. One that takes a fixed key (`auth = 'header'`) has the
 * header it goes in; each connection keeps its own key.
 *
 * A built-in of the release that serves its vendor's MCP server (its
 * manifest's `mcp`) has a row too, keyed by its name and made on the
 * first connection to it in the deployment. Once a release moves it to
 * another server, the next connection learns the sign-in there again and
 * moves the row (src/connector-providers.ts `prepareBuiltIn`).
 */
export const connectors = sqliteTable(
  "connectors",
  {
    id: text().primaryKey(),
    /** The server's URL, as the URL parser writes it. */
    url: text().notNull(),
    /**
     * `url` as `mcpServerKey` writes it, for its unique index alone: one
     * connector per server, however its URL is spelled.
     */
    server: text().notNull(),
    /** A connector made from a URL: its version. None for a built-in. */
    version: text().references(() => connectorVersions.id),
    /**
     * The `resource` its metadata names (RFC 9728), the same URL as the
     * server's spelled as the server spells it: what its sign-in asks
     * tokens for (RFC 8707). None for a key.
     */
    resource: text(),
    auth: text({ enum: ["oauth", "header"] }).notNull(),
    /** The header a key goes in, in lower case. */
    header: text(),
    issuer: text(),
    authorizationEndpoint: text("authorization_endpoint"),
    tokenEndpoint: text("token_endpoint"),
    revocationEndpoint: text("revocation_endpoint"),
    /** The scopes asked for, space-separated, as the server named them. */
    scopes: text(),
    /** Whether the issuer said its answers carry `iss` (RFC 9207). */
    issParameter: integer("iss_parameter", { mode: "boolean" }),
    registration: text({
      enum: ["dynamic", "metadata_document", "preregistered"],
    }),
    clientId: text("client_id"),
    clientSecret: text("client_secret"),
    clientAuthentication: text("client_authentication", {
      enum: ["none", "client_secret_post", "client_secret_basic"],
    }),
    /** The admin who added it from a URL; `release` for a built-in. */
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at").notNull(),
  },
  (table) => [uniqueIndex("connectors_server_idx").on(table.server)]
);

/**
 * The tools an admin blocked on a connector made from a URL, by the name
 * its server lists them under: offered to nobody, and refused at the call
 * before anything goes out (src/mcp-connectors.ts). A name may be blocked
 * before any list holds it.
 */
export const connectorBlockedTools = sqliteTable(
  "connector_blocked_tools",
  {
    connectorId: text("connector_id")
      .notNull()
      .references(() => connectors.id),
    name: text().notNull(),
    blockedBy: text("blocked_by").notNull(),
    blockedAt: timestamp("blocked_at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.connectorId, table.name] })]
);

/**
 * The tools an admin blocked on a native suite (Google Workspace, Microsoft
 * 365), by its provider (`google`, `microsoft`) and the name its release
 * declares them under (GRA-2383): what `connector_blocked_tools` is for a
 * connector, which a suite has no `connectors` row for. No choice on any
 * of its connections allows such a tool, and a call of it is refused
 * before anything goes out (src/tool-choices.ts).
 */
export const suiteBlockedTools = sqliteTable(
  "suite_blocked_tools",
  {
    provider: text().notNull(),
    name: text().notNull(),
    blockedBy: text("blocked_by").notNull(),
    blockedAt: timestamp("blocked_at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.provider, table.name] })]
);

/**
 * What each tool of a connection to a connector (one made from a URL or a
 * vendor's MCP built-in) or to a native suite (Google Workspace, Microsoft
 * 365) may do when the chat's agent calls it (GRA-2383): `never`, `read`
 * (only for a tool that only reads) or `write` (held for its person as a
 * change). One row per connection and tool, set by an admin for a shared
 * connection and by its owner for a personal one (src/tool-choices.ts). A
 * tool with no row is refused, as one set to `never` is. A connector's
 * tool's row goes with the first read of its list kept that doesn't hold
 * it (src/mcp-connectors.ts `currentList`). Composio's own
 * choices stay in `connections.tools` until GRA-2329 deletes them.
 */
export const connectionToolChoices = sqliteTable(
  "connection_tool_choices",
  {
    connectionId: text("connection_id")
      .notNull()
      .references(() => connections.id),
    tool: text().notNull(),
    choice: text({ enum: ["never", "read", "write"] }).notNull(),
    /** Who set it last: an admin, or the personal connection's owner. */
    chosenBy: text("chosen_by").notNull(),
    chosenAt: timestamp("chosen_at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.connectionId, table.tool] })]
);

/**
 * The tools a connector's server listed for a connection at its last read
 * (`connections.tool_list_read_at`), each replaced whole by the next read:
 * what a call of it is checked against, what its class is computed from
 * (src/tool-rules.ts), and its description, kept for tool search. Only
 * tools whose schemas passed the checks are kept; a tool the server listed
 * twice isn't. `input_schema` and `output_schema` are JSON text, and
 * `annotations` the hints the rules read.
 */
export const connectionTools = sqliteTable(
  "connection_tools",
  {
    connectionId: text("connection_id")
      .notNull()
      .references(() => connections.id),
    name: text().notNull(),
    description: text(),
    inputSchema: text("input_schema").notNull(),
    outputSchema: text("output_schema"),
    annotations: text({ mode: "json" })
      .$type<{ readOnlyHint?: boolean; destructiveHint?: boolean }>()
      .notNull(),
  },
  (table) => [primaryKey({ columns: [table.connectionId, table.name] })]
);

/**
 * One side effect per subject, person, connection, action and idempotency
 * key: its claim while it runs, then its result, returned to a repeat
 * instead of calling out again. Never keyed by the key alone: App and agent
 * code chooses keys, so one subject's key must never reach another
 * subject's result, another person's, or another action's.
 *
 * `input_hash` is the SHA-256 of the call's resource and input, so a key
 * can't be reused for a different call. `state` is `running` while the call
 * is out, `done` once its result is stored, `failed` once the tool's error
 * is stored (a tool may have acted before it failed, so that is final too),
 * `unknown` when the call failed after it may have reached the server,
 * `declined` when its held side effect was declined (`output` says
 * why): the same call made again fails, never asks again;
 * and, for a call of unknown outcome its person resolved, `resolved` when
 * they said it happened (never sent again) and `freed` when they said it
 * didn't (one more send of the same input takes the key, `running` again).
 * Rows are never deleted, so no key is ever used twice: past retention, or
 * when too large, an answer's output is dropped and a repeat is refused.
 */
export const idempotentCalls = sqliteTable(
  "idempotent_calls",
  {
    subjectType: text("subject_type", {
      enum: ["app", "agent", "workflow"],
    }).notNull(),
    subjectId: text("subject_id").notNull(),
    onBehalfOf: text("on_behalf_of").notNull(),
    connectionId: text("connection_id").notNull(),
    action: text().notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    inputHash: text("input_hash").notNull(),
    state: text({
      enum: [
        "running",
        "done",
        "failed",
        "unknown",
        "declined",
        "resolved",
        "freed",
      ],
    }).notNull(),
    /**
     * Once done or failed: the result as returned to the first call, while
     * it is kept.
     */
    output: text(),
    provenance: text(),
    /** When the key was first claimed: a recovery's horizon counts from it. */
    createdAt: timestamp("created_at").notNull(),
    /**
     * When the call now under way, or last under way, claimed the key: the
     * first claim, or a recovery's retake. A claim older than the claim
     * timeout no longer runs, so its call may be recovered. A row from
     * before this column counts as claimed long ago, which it was.
     */
    claimedAt: timestamp("claimed_at")
      .notNull()
      .default(sql`0`),
    /**
     * The native connector build (`name@version+<code hash>`) that first
     * claimed the key; null for a remote server's call. A call is recovered
     * only by the build that made it: another may tag, find or repeat
     * differently, whether or not its version was bumped.
     */
    connectorVersion: text("connector_version"),
    /**
     * The one resource the call's capability named, or null for the whole
     * connection: what reading the answer later is authorised against
     * again (`heldOutcome`).
     */
    resource: text(),
    /**
     * The exact input, as JSON, while the call may be of unknown outcome:
     * kept from its claim until it is answered or freed, and while it is
     * unknown, so its person sees what was sent before they resolve it.
     */
    input: text(),
    /**
     * Where the call came from, as its capability said (mode, App version,
     * permission, context and the App's resource binding, if any), as
     * JSON, kept as long as `input`: what core checks again before it signs
     * a resolution of it, and connect compares the resolution with.
     */
    origin: text(),
    /**
     * A random ID, set at the first claim: where a list of calls of unknown
     * outcome goes on after this one, with `created_at` (its cursor). Never
     * a row number, which would tell how many calls anyone made in between,
     * and which the database may renumber. Empty only on a declined row,
     * which no list shows. Not backfilled: nothing with this table is
     * released (a hard cut), so no deployment holds rows from before it
     * that a list would show.
     */
    listId: text("list_id").notNull().default(""),
  },
  (table) => [
    primaryKey({
      columns: [
        table.subjectType,
        table.subjectId,
        table.onBehalfOf,
        table.connectionId,
        table.action,
        table.idempotencyKey,
      ],
    }),
    index("idempotent_calls_created_idx").on(table.createdAt),
    // How a held action ended, found by the key connect made for it.
    index("idempotent_calls_key_idx").on(table.idempotencyKey),
    // A person's calls of unknown outcome, listed and waited on.
    index("idempotent_calls_person_state_idx").on(
      table.onBehalfOf,
      table.state
    ),
    // A person's list, page by page, in the order it goes.
    index("idempotent_calls_person_list_idx").on(
      table.onBehalfOf,
      table.createdAt,
      table.listId
    ),
    // The inputs past retention, swept on every claim: only the rows that
    // still keep one, never every old row.
    index("idempotent_calls_kept_input_idx")
      .on(table.createdAt)
      .where(sql`${table.input} IS NOT NULL`),
  ]
);

/**
 * Side effects held until the person they act for confirms them (threat
 * model R7, CN7, CN15): those from chat or from a person using an App.
 * The exact call, and everything its confirmation is checked against.
 * One per subject, person, connection, action and idempotency key, like the
 * answers above, so a repeat of the call finds the same one. A row exists
 * only while it waits: confirming, declining or dropping it deletes it, in
 * one batch with its audit event.
 *
 * `account_id` is the connection's account when it was held: confirmed on
 * a connection that reaches another account, it is refused. `input` is the
 * call's input as JSON, and `input_hash` the SHA-256 of its resource and
 * input, which the confirmation names. `permission_id` and `context` (JSON)
 * are what core checks again when the person confirms it.
 */
export const pendingActions = sqliteTable(
  "pending_actions",
  {
    id: text().primaryKey(),
    subjectType: text("subject_type", {
      enum: ["app", "agent", "workflow"],
    }).notNull(),
    subjectId: text("subject_id").notNull(),
    onBehalfOf: text("on_behalf_of").notNull(),
    /** Asked for with the person there (`interactive`), or by a run. */
    mode: text({ enum: ["interactive", "workflow"] }).notNull(),
    appVersion: integer("app_version"),
    connectionId: text("connection_id").notNull(),
    accountId: text("account_id"),
    resource: text(),
    action: text().notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    input: text().notNull(),
    inputHash: text("input_hash").notNull(),
    /** Null for a read that needs no grant (core's ungranted-reads.ts). */
    permissionId: text("permission_id"),
    context: text().notNull(),
    createdAt: timestamp("created_at").notNull(),
    /**
     * The App's approved resource binding the call came through, as JSON
     * (`HeldBinding`): core checks it again before confirming. Null for
     * any other call.
     */
    binding: text(),
    /**
     * The stamp core recorded for a workflow run's mail (`ConnectCall`'s
     * `stamp`), sent with the call once its person confirms it. Null for
     * any other call.
     */
    stamp: text(),
    /**
     * When it ends unconfirmed: a write held in a chat on a chat platform
     * (a Teams card scrolls away, and its values may have moved on) ends
     * at midnight of the company's day it was held on, as core signed it
     * (`CapabilityClaims.heldUntil`). Null for one that waits until it is
     * decided, as every other does.
     */
    endsAt: timestamp("ends_at"),
    /**
     * Held in a chat app's conversation (`CapabilityClaims.chatApp`), which
     * Grasp never shows as a chat: decided on its card there, and left out
     * of Grasp's own list (`listPendingActions`).
     */
    chatApp: integer("chat_app", { mode: "boolean" }).notNull().default(false),
    /**
     * For a read held because it would visit web addresses its person
     * didn't type (call.ts `visitsOf`): those addresses, as JSON, that its
     * card names. Null for any other held call.
     */
    visits: text(),
  },
  (table) => [
    uniqueIndex("pending_actions_call_idx").on(
      table.subjectType,
      table.subjectId,
      table.onBehalfOf,
      table.connectionId,
      table.action,
      table.idempotencyKey
    ),
    // A person's list, and dropping theirs when they are removed.
    index("pending_actions_person_idx").on(table.onBehalfOf),
    // Dropping a disconnected connection's.
    index("pending_actions_connection_idx").on(table.connectionId),
    // Dropping an ended run's, by the range of its steps' keys.
    index("pending_actions_key_idx").on(table.idempotencyKey),
    // Ending those whose day is over.
    index("pending_actions_ends_idx")
      .on(table.endsAt)
      .where(sql`${table.endsAt} IS NOT NULL`),
  ]
);

/**
 * OAuth flows under way: one row from the moment a person starts
 * connecting until the provider sends them back, at most ten minutes.
 * Keyed by the SHA-256 of the flow's `state`, so the state itself, which
 * travels through the browser, is stored nowhere. A flow is taken the
 * first time its state comes back, whatever happens next, so it is used at
 * most once: marked finishing (`finishing_until`) while its code is
 * exchanged and what it got is kept, so an owed revoke waits for it
 * (revocations.ts), and deleted once it is done. `verifier` is the PKCE
 * code verifier, sealed like a token (src/vault.ts).
 */
export const oauthFlows = sqliteTable(
  "oauth_flows",
  {
    stateHash: text("state_hash").primaryKey(),
    /** The person who started it: only they can finish it. */
    userId: text("user_id").notNull(),
    provider: text().notNull(),
    scope: text({ enum: ["personal", "shared"] }).notNull(),
    tenant: text().notNull(),
    redirectUri: text("redirect_uri").notNull(),
    returnTo: text("return_to").notNull(),
    verifier: text().notNull(),
    expiresAt: timestamp("expires_at").notNull(),
    /** Until when a taken flow holds its row, at most; null until taken. */
    finishingUntil: timestamp("finishing_until"),
  },
  (table) => [
    index("oauth_flows_expires_idx").on(table.expiresAt),
    // Offboarding spends a removed person's open flows.
    index("oauth_flows_user_id_idx").on(table.userId),
  ]
);

/**
 * Composio flows under way: one row from the moment an admin consents to
 * connecting a Composio toolkit until Composio sends them back, at most ten
 * minutes. Keyed by the SHA-256 of the flow's `state`, like an OAuth flow,
 * and taken (deleted) the first time its state comes back. The auth config
 * and the connected account are the ones connect made at Composio for this
 * flow: finishing checks the account is that one, active, for that
 * toolkit. `tools` are the tools the admin allowed, as `connections.tools`
 * holds them. `flow_id` ties the admin's consent to the connection it led
 * to, in the audit log.
 */
export const composioFlows = sqliteTable(
  "composio_flows",
  {
    stateHash: text("state_hash").primaryKey(),
    flowId: text("flow_id").notNull(),
    /** The admin who consented: only they can finish it. */
    userId: text("user_id").notNull(),
    toolkit: text().notNull(),
    authConfigId: text("auth_config_id").notNull(),
    connectedAccountId: text("connected_account_id").notNull(),
    tools: text().notNull(),
    returnTo: text("return_to").notNull(),
    expiresAt: timestamp("expires_at").notNull(),
    /**
     * The Composio user the account is made for (this deployment's host):
     * the session that serves it must be that user's. Null for a flow
     * started before sessions, which can't finish.
     */
    composioUserId: text("composio_user_id"),
  },
  (table) => [
    index("composio_flows_expires_idx").on(table.expiresAt),
    index("composio_flows_user_id_idx").on(table.userId),
  ]
);

/**
 * What connect made at Composio and still has to delete there: a flow
 * that didn't finish, or a connection that was disconnected, while
 * Composio didn't take the deletion or connect had no Composio key. The
 * clock tries again at `retry_at`, waiting longer after each failed
 * `attempts`, until everything is gone. An account left there may hold
 * tokens, so nothing is forgotten.
 */
export const composioCleanups = sqliteTable(
  "composio_cleanups",
  {
    id: text().primaryKey(),
    /**
     * No longer read or written: a legacy MCP server to delete, before
     * sessions. Migration 0044 cleared it; dropped in the next release.
     */
    serverId: text("server_id"),
    connectedAccountId: text("connected_account_id"),
    authConfigId: text("auth_config_id"),
    sessionId: text("session_id"),
    /**
     * For a flow's cleanup: the marker everything the flow made at Composio
     * carries in its name, which finds what no ID column names (an ID whose
     * write failed after Composio made it).
     */
    marker: text(),
    attempts: integer().notNull().default(0),
    retryAt: timestamp("retry_at").notNull(),
    createdAt: timestamp("created_at").notNull(),
  },
  (table) => [index("composio_cleanups_retry_idx").on(table.retryAt)]
);

/**
 * Sends of a tool list to Composio not yet answered, by connection and
 * count (`connections.tools_sent_seq`): one may still land at Composio
 * after a later send, so a send counted while one sent shortly before it
 * is here settles nothing (src/composio-connections.ts). Removed once
 * answered, or once a later send settles.
 */
export const composioToolSends = sqliteTable(
  "composio_tool_sends",
  {
    connectionId: text("connection_id").notNull(),
    seq: integer().notNull(),
    sentAt: timestamp("sent_at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.connectionId, table.seq] })]
);

/**
 * A connection's OAuth tokens, sealed with AES-GCM (src/vault.ts): nothing
 * here is readable without the key, which only connect holds. The sealed
 * value names the key that sealed it, so a rotated key can still open it.
 * `access_expires_at` is kept in the clear, so a read knows when to
 * refresh without opening anything.
 *
 * `generation` goes up with every write; a write names the generation it
 * read, so a refresh that finishes after a disconnect or another refresh
 * changes nothing (it would store stale tokens, or bring deleted ones
 * back). `refresh_until` is a short lease: while it runs, one refresh is
 * under way and others wait for its result, across isolates.
 *
 * `granted_scopes` is what the provider last said these tokens were
 * granted (its token answer's `scope`), as it said it; null when it said
 * nothing, or for tokens stored before connect kept it. It tells a
 * connection made before its connector asked for a right from one the
 * provider refuses for another reason (tokens.ts `markIfGrantLacks`).
 */
export const connectionTokens = sqliteTable("connection_tokens", {
  connectionId: text("connection_id")
    .primaryKey()
    .references(() => connections.id),
  sealed: text().notNull(),
  accessExpiresAt: timestamp("access_expires_at").notNull(),
  generation: integer().notNull(),
  refreshUntil: timestamp("refresh_until"),
  grantedScopes: text("granted_scopes"),
  updatedAt: timestamp("updated_at").notNull(),
  /**
   * Until when the connection's vendor asked for no more calls: every call
   * that reads the connection's credential before then is refused, as
   * `connect.rate_limited`, and never reaches the vendor (tokens.ts
   * `pauseFor`). Null until it first asks.
   */
  pausedUntil: timestamp("paused_until"),
});

/**
 * A place of a shared connection an admin picked for one of its
 * connector's syncs (`places: "picked"`: a shared drive, a document
 * library): the only places that sync reads of it (sync.ts). Who picked
 * is in the audit log, not here.
 */
export const syncPicks = sqliteTable(
  "sync_picks",
  {
    connectionId: text("connection_id")
      .notNull()
      .references(() => connections.id),
    /** The connector's sync, such as `shared-drives`. */
    feed: text().notNull(),
    /** The place's ID at the provider, as the sync listed it. */
    place: text().notNull(),
    pickedAt: timestamp("picked_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.connectionId, table.feed, table.place] }),
  ]
);

/**
 * Connect's listing, for the Brain, of the places of a personal
 * connection's sync of places its account lists itself (`places:
 * "listed"`: a mailbox's folders), as brain-listings.ts reads it, a read a
 * sync: where the listing under way goes on from (`cursor`, null when none
 * is), when it is next read (`due_at`), when its list was last whole
 * (`listed_at`, null before the first), the version of that list, one
 * more each time a whole listing replaces it, which core's copy follows,
 * and its generation, one more at every write of a read of it, which
 * fences the next: a read lands only on the listing as it read it. Its
 * list is `brain_listed_places`.
 */
export const brainListings = sqliteTable(
  "brain_listings",
  {
    connectionId: text("connection_id")
      .notNull()
      .references(() => connections.id),
    /** The connector's sync, such as `mail`. */
    feed: text().notNull(),
    cursor: text(),
    dueAt: timestamp("due_at").notNull(),
    listedAt: timestamp("listed_at"),
    version: integer().notNull().default(0),
    generation: integer().notNull().default(0),
  },
  (table) => [primaryKey({ columns: [table.connectionId, table.feed] })]
);

/**
 * A place of a personal connection's sync of listed places, as connect
 * listed it for the Brain (`brain_listings`): of its last whole listing
 * (`whole`), the only places the Brain reads that sync at
 * (brain-places.ts); or found by the listing under way, which replaces
 * the whole list only once it reaches its end, so a listing given up
 * part-way changes nothing the Brain reads.
 */
export const brainListedPlaces = sqliteTable(
  "brain_listed_places",
  {
    connectionId: text("connection_id")
      .notNull()
      .references(() => connections.id),
    feed: text().notNull(),
    /** The place's ID at the provider, as the sync listed it. */
    place: text().notNull(),
    whole: integer({ mode: "boolean" }).notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.connectionId, table.feed, table.whole, table.place],
    }),
  ]
);

/**
 * A revoke at its provider still owed for a connection's grant (GRA-1191,
 * GRA-1196): the provider was down, or refused, when the connection was
 * disconnected (`disconnected`), or its tokens went while the grant was
 * still valid because it was asked to connect again (`needs_reauth`). The
 * row holds its own sealed copy of the tokens to revoke with (sealed for
 * the connection, as `connection_tokens` are), so the connection's tokens
 * go as ever and nothing calls with these: only the cron trigger opens
 * them, to revoke (`retryRevocations`, src/revocations.ts). A connection
 * can owe more than one: the grant asked again for, then the one that
 * replaced it. `attempts` counts the failed tries, each waiting longer,
 * until `retry_at`.
 */
export const tokenRevocations = sqliteTable(
  "token_revocations",
  {
    id: text().primaryKey(),
    connectionId: text("connection_id")
      .notNull()
      .references(() => connections.id),
    sealed: text().notNull(),
    reason: text({ enum: ["disconnected", "needs_reauth"] }).notNull(),
    attempts: integer().notNull().default(0),
    retryAt: timestamp("retry_at").notNull(),
    createdAt: timestamp("created_at").notNull(),
  },
  (table) => [
    index("token_revocations_retry_idx").on(table.retryAt),
    index("token_revocations_connection_idx").on(table.connectionId),
  ]
);

/**
 * Revokes connect gave up on (src/revocations.ts): its retries ran a year,
 * or the tokens it held stopped opening. The grant may still be live at
 * the provider, so the company's admins see it to revoke it there by hand
 * (src/revocations-by-hand.ts), for `givenUpShownMs` after. Nothing to
 * revoke with is kept: the row names the connection and how it ended.
 */
export const givenUpRevocations = sqliteTable(
  "given_up_revocations",
  {
    id: text().primaryKey(),
    connectionId: text("connection_id")
      .notNull()
      .references(() => connections.id),
    owedFor: text("owed_for", {
      enum: ["disconnected", "needs_reauth"],
    }).notNull(),
    reason: text({ enum: ["expired", "unreadable", "moved"] }).notNull(),
    attempts: integer().notNull(),
    owedAt: timestamp("owed_at").notNull(),
    givenUpAt: timestamp("given_up_at").notNull(),
  },
  (table) => [index("given_up_revocations_at_idx").on(table.givenUpAt)]
);

/**
 * Audit events core hasn't appended to the audit log yet. Each call's
 * events are stored here, with the call's own result where it has one;
 * core's clock takes them and acknowledges those it appended
 * (src/audit.ts). `event` is the event as JSON.
 */
export const auditOutbox = sqliteTable("audit_outbox", {
  id: text().primaryKey(),
  event: text().notNull(),
  createdAt: timestamp("created_at").notNull(),
});

/**
 * Outbox rows a drain moved out because the audit log can't take them:
 * `refused` (not an event to the release that drained it, or over the size
 * cap) or `conflict` (the log holds its ID with other content, a bug or a
 * forgery). Kept as they were, for someone to look at; the chain records
 * each with an `audit.gap` naming its ID and reason (src/audit-outbox.ts in
 * core). Nothing reads them.
 */
export const auditOutboxRejected = sqliteTable(
  "audit_outbox_rejected",
  {
    // Its own key, so a second row with the same event ID is kept too.
    seq: integer().primaryKey(),
    id: text().notNull(),
    event: text().notNull(),
    reason: text({ enum: auditRejectReasons }).notNull(),
    /** When the row was stored in the outbox. */
    createdAt: timestamp("created_at").notNull(),
    rejectedAt: timestamp("rejected_at").notNull(),
  },
  (table) => [index("audit_outbox_rejected_id").on(table.id)]
);

/**
 * What a native connector's side effect changed, its old and new values
 * (an Excel row's cells before and after), kept for whoever audits it: the
 * audit log holds no input or output, only `hash` in the call's
 * `connection.call` event (`changeHash`), the SHA-256 of `change` as
 * stored here, so the log vouches for these values and anyone can check
 * them against it. `change` is `{ before, after }` as JSON. Stored in one
 * batch with the call's answer and events: never one without the other.
 * `request_id` is the call's capability ID, as its events name it.
 */
export const callChanges = sqliteTable(
  "call_changes",
  {
    id: text().primaryKey(),
    requestId: text("request_id").notNull(),
    connectionId: text("connection_id").notNull(),
    action: text().notNull(),
    resource: text(),
    onBehalfOf: text("on_behalf_of").notNull(),
    change: text().notNull(),
    hash: text().notNull(),
    createdAt: timestamp("created_at").notNull(),
  },
  (table) => [
    // Found by the hash its audit event carries.
    index("call_changes_hash_idx").on(table.hash),
  ]
);

/** Who a source of `event_sources` reads for (its `consumer`). */
export const sourceConsumers = ["workflows", "brain"] as const;

/** One of `sourceConsumers`. */
export type SourceConsumer = (typeof sourceConsumers)[number];

/**
 * Where connect listens for events a workflow's trigger waits for
 * (src/events.ts): one row per connection, event type and resource,
 * while some App listens there. `resource` is the mailbox or drive a
 * permission names, or `''` for the account's own, which a permission on
 * the whole connection covers. `cursor` is where reading what changed
 * goes on from: the provider's delta or next-page link, null until the
 * first read sets it. Reading is due at `poll_at`, the one time every
 * read is claimed by. `failures` counts reads that
 * failed in a row, each waiting longer, back to none with each read kept,
 * but a sync's page other than its changes once they reached
 * `failedLimit` (src/events.ts `failuresKept`); `quiet`, a sync's polls in a row that
 * found nothing new, each waiting longer. `failing_told_at` is when the
 * audit log was told the source is failing (`connection.events.failed` or
 * `refused`: at `failedLimit` failures in a row, or for a sync's source at
 * `syncFailedLimit`), until the stretch of failing ends: a read kept, or
 * for a sync's source, a page of its changes kept (src/events.ts
 * `toldKept`), or the connection signed in to again; or, for a sync's
 * source, when its vendor's rate limit had held it for over a day.
 * `limited_since` is when a sync's source was first rate limited since a
 * read of it was last kept, or the connection signed in to again
 * (src/events.ts `waitedOutLimit`): a rate limit counts no failure, so
 * this is what says how long the vendor has had it wait.
 * `leased_until` is the `poll_at` the last read to take the source set as
 * it took it: while the two are equal and ahead, that read holds it; any
 * other `poll_at` ahead is only when it is due (src/events.ts `heldSql`).
 * `read_at` is when the
 * last read that reached the end of what the provider had began (one that
 * stopped with more to come leaves it), and `lost_at` when the source
 * last lost its cursor, until it has one again; for a sync's source, when
 * it last lost its place, until the listing it then reads from the start
 * finishes (src/declared-syncs.ts). `dropping_since` is when
 * its polls began leaving out records that don't fit its event, until a
 * poll keeps what it reads with none left out: the owners of its triggers
 * are told once each time it is set, as they listen (core's
 * connector-source-notices.ts, which names each notice by it).
 * Events are only of what the source got after `created_at`.
 * `consumer` is who the source reads for, fixed when it starts: the
 * workflows that listen there (`workflows`, by core's listeners), or the
 * Brain (`brain`, a release's sync of Brain items on a connection core
 * names for it). Each consumer starts and stops only its own sources, and
 * takes and settles only their events (src/events.ts); the key leaves it
 * out, so the two never hold one place at once, nor its index.
 */
export const eventSources = sqliteTable(
  "event_sources",
  {
    id: text().primaryKey(),
    connectionId: text("connection_id").notNull(),
    type: text().notNull(),
    resource: text().notNull(),
    cursor: text(),
    pollAt: timestamp("poll_at").notNull(),
    failures: integer().notNull().default(0),
    quiet: integer().notNull().default(0),
    readAt: timestamp("read_at"),
    lostAt: timestamp("lost_at"),
    createdAt: timestamp("created_at").notNull(),
    updatedAt: timestamp("updated_at").notNull(),
    droppingSince: timestamp("dropping_since"),
    failingToldAt: timestamp("failing_told_at"),
    consumer: text({ enum: sourceConsumers }).notNull().default("workflows"),
    limitedSince: timestamp("limited_since"),
    leasedUntil: timestamp("leased_until"),
  },
  (table) => [
    uniqueIndex("event_sources_key_idx").on(
      table.connectionId,
      table.type,
      table.resource
    ),
    index("event_sources_poll_idx").on(table.pollAt),
  ]
);

/**
 * Events sources reported that core hasn't delivered yet: core takes those
 * due (`retry_at`), delivers them to workflows, and settles them. One per
 * source and the provider's ID of the item (`key`), so an item read twice
 * waits once. A failed delivery is tried again later, `attempts` making
 * each wait longer. `event` is the event as JSON, read from connection
 * `connection_id`: only an active connection's are delivered, and a
 * disconnected one's are dropped. `triggered_at`, once core started its
 * triggers and put off its routing to waiting runs: from then on it is in
 * the second queue core takes from, so it never holds a trigger start
 * back (events.ts `takeConnectorEvents`), nor counts toward the room a
 * read needs (`outboxHeld`): it leaves within a day, dropped by core.
 */
export const connectorEvents = sqliteTable(
  "connector_events",
  {
    id: text().primaryKey(),
    key: text().notNull(),
    connectionId: text("connection_id").notNull(),
    event: text().notNull(),
    attempts: integer().notNull().default(0),
    retryAt: timestamp("retry_at").notNull(),
    createdAt: timestamp("created_at").notNull(),
    triggeredAt: timestamp("triggered_at"),
  },
  (table) => [
    uniqueIndex("connector_events_key_idx").on(table.key),
    // The first queue, in order, and what counts toward the outbox's room
    // (events.ts `outboxHeld`): the events whose triggers haven't started.
    index("connector_events_fresh_idx")
      .on(table.retryAt)
      .where(sql`${table.triggeredAt} IS NULL`),
    // The second queue, each connection's in order: up to a day of
    // put-off events, read a connection at a time (`takeConnectorEvents`).
    index("connector_events_put_off_idx")
      .on(table.connectionId, table.retryAt, table.id)
      .where(sql`${table.triggeredAt} IS NOT NULL`),
    index("connector_events_connection_idx").on(table.connectionId),
  ]
);

/**
 * People whose erasure has begun (person-erasure.ts), by their user ID:
 * connect makes nothing new of theirs once it has, so nothing a flow or a
 * call still under way finishes after the erasure emptied what was theirs
 * comes back. Never removed: an erasure is final.
 */
export const erasedPeople = sqliteTable("erased_people", {
  userId: text("user_id").primaryKey(),
  beganAt: timestamp("began_at").notNull(),
});

/**
 * The organization's own key for each AI provider (ai-providers.ts),
 * sealed with the vault, bound to its provider and, for an
 * OpenAI-compatible endpoint, the base URL it goes to: a key moved to
 * another row, or a base URL changed in the database, doesn't open. Never
 * read back to core: only its mask, its first and last characters.
 */
export const aiProviderKeys = sqliteTable("ai_provider_keys", {
  provider: text().primaryKey(),
  sealed: text().notNull(),
  mask: text().notNull(),
  /** Only for an OpenAI-compatible endpoint: the base URL its key goes to. */
  baseUrl: text("base_url"),
  createdAt: timestamp("created_at").notNull(),
  updatedAt: timestamp("updated_at").notNull(),
});
