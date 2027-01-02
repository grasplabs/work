import {
  atIssuersHost,
  connectorManifestSchema,
  isPaid,
  mcpServerAddress,
  mcpServerKey,
} from "@grasp-os/runtime/connector";
import type {
  ConnectorManifest,
  McpManifest,
} from "@grasp-os/runtime/connector";
import { actorOf } from "@grasp-os/shared/audit";
import type { AuditEntry } from "@grasp-os/shared/audit";
import { connectErrors } from "@grasp-os/shared/connect";
import type { ConnectionPerson } from "@grasp-os/shared/connection-person";
import { connectionErrors } from "@grasp-os/shared/connections-api";
import type { ConnectorExists } from "@grasp-os/shared/connections-api";
import {
  clientConnectorIdSchema,
  urlConnectorIdSchema,
} from "@grasp-os/shared/connectors";
import { errorFields, log } from "@grasp-os/shared/log";
import { waitUntil } from "cloudflare:workers";
import { and, eq, exists, inArray, isNotNull, like, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { oneRow, recordEventIf } from "../audit.ts";
import { heldDeletions } from "../calls/held-deletions.ts";
import {
  releaseManifest,
  releaseManifests,
} from "../connectors/bundled-connectors.ts";
import { liveClientManifest } from "../connectors/client-connectors.ts";
import { headerCredential } from "../credentials/credential.ts";
import { giveUpOwed } from "../credentials/owed-revokes.ts";
import {
  appProvider,
  graspApp,
  providerFor,
} from "../credentials/providers.ts";
import type {
  ApiKeyProviderConfig,
  ConnectorServer,
  OAuthClientCredentials,
  OAuthProviderConfig,
  ProviderAccount,
  ProviderConfig,
} from "../credentials/providers.ts";
import { resealBatchSize, vaultFor } from "../credentials/vault.ts";
import type { Vault } from "../credentials/vault.ts";
import {
  connectionTokens,
  connectionToolChoices,
  connectionTools,
  connections,
  connectors,
  connectorVersions,
  oauthFlows,
  pendingActions,
  tokenRevocations,
} from "../db/schema.ts";
import type { Outbound } from "../network/company-network.ts";
import { maxListedTools } from "./listed-tools.ts";
import {
  clientFor,
  discoverSignIn,
  enteredClient,
  isPinned,
} from "./mcp-discovery.ts";
import type { GivenClient, PinnedSignIn, SignIn } from "./mcp-discovery.ts";
import { McpError, modernMcpServer } from "./mcp.ts";

// A connector served through its vendor's MCP server, as the rest of
// connect signs in to it: a provider like any app's, built from its row
// in `connectors` instead of a release's record, so the flows, the vault,
// refreshing under the lease and revoking at disconnect are the ones every
// connection has (credentials/oauth.ts, credentials/tokens.ts,
// credentials/revocations.ts). Two kinds have a row: one an admin made from a
// URL (mcp-connectors.ts `addConnector`), and a built-in of the release whose
// manifest has `mcp`, whose row is made on its first connection and moved when
// a release moves its server (`prepareBuiltIn`). The row is only state: what
// either connector is comes from its manifest (`manifestOf`).
//
// A built-in may sign in with Grasp's own app at its vendor
// (`registration: "grasp"`): its client is the deployment's entry
// `connector:<name>` in `APP_OAUTH_CLIENTS` (`graspClientOf`), read at
// each sign-in and renewal, and used only at the vendor's sign-in its
// manifest pins (`mcp.oauth`): its issuer and endpoints, learned from the
// server, must be those exactly, when its row is written and each time
// its client is bound to a request, so a server whose metadata names
// another host never receives Grasp's secret. Its row keeps that client's
// ID alone, never its secret, and its flows go through the OAuth relay,
// whose one address is what Grasp registers with the vendor. Where the deployment has no
// such entry (on-prem, or before the vendor approved Grasp's app), an
// admin enters the company's client, as for `registration: "client"`,
// and once a row holds the company's client it keeps it: only an admin
// entering a client changes the client a row holds. The company's client is
// held to the sign-in a manifest pins as Grasp's is, for `"grasp"` and for
// a `"client"` that pins one: a row off it binds no client, and an admin
// enters the client again.

export type ConnectorRow = typeof connectors.$inferSelect;

/** A built-in of this release that serves its vendor's MCP server. */
export interface BuiltIn {
  name: string;
  title: string;
  /** How the catalog shows it, as its manifest says. */
  catalog: ConnectorManifest["catalog"];
  mcp: McpManifest;
}

/** The built-in named `name`, if this release has one. */
export const builtIn = (name: string): BuiltIn | undefined => {
  const manifest = releaseManifest(name);
  return manifest?.mcp === undefined
    ? undefined
    : {
        name,
        title: manifest.title ?? name,
        catalog: manifest.catalog,
        mcp: manifest.mcp,
      };
};

/**
 * Whether the tool `tool` of the connector `id` is a paid one, as its
 * built-in declares in `mcp.paid` (runtime's `isPaid`). Never a tool of a
 * connector made from a URL: nothing declares any.
 */
export const isPaidConnectorTool = (id: string, tool: string): boolean => {
  const manifest = releaseManifest(id);
  return manifest?.mcp !== undefined && isPaid(manifest, tool);
};

/** Every built-in of this release that serves an MCP server. */
export const builtIns = (): BuiltIn[] =>
  releaseManifests().flatMap(({ name }) => {
    const each = builtIn(name);
    return each === undefined ? [] : [each];
  });

// A release serves each server through at most one built-in.
const byServer = new Map(
  builtIns().map((each) => [mcpServerKey(each.mcp.url), each])
);

/** The built-in that serves the server at `url`, if one does. */
export const builtInAt = (url: string): BuiltIn | undefined =>
  byServer.get(mcpServerKey(url));

/** A URL connector superseded by a built-in can only reconnect its accounts. */
export const supersededBy = (
  server: ConnectorServer | undefined
): ConnectorExists | undefined => {
  if (
    server === undefined ||
    !urlConnectorIdSchema.safeParse(server.id).success
  ) {
    return undefined;
  }
  const replacement = builtInAt(server.url);
  return (
    replacement && { connector: replacement.name, name: replacement.title }
  );
};

/** Whether `id` names a connector: a built-in, or one made from a URL. */
export const isConnectorId = (id: string): boolean =>
  builtIn(id) !== undefined || urlConnectorIdSchema.safeParse(id).success;

/**
 * The manifest stored for URL-made connector `id`'s version, if this
 * release reads it as one that serves an MCP server under that ID.
 */
export const storedManifest = (
  id: string,
  stored: unknown
): ConnectorManifest | undefined => {
  const parsed = connectorManifestSchema.safeParse(stored);
  return parsed.success &&
    parsed.data.name === id &&
    parsed.data.mcp !== undefined
    ? parsed.data
    : undefined;
};

/** Connector `id`'s manifest (`manifestOf`), as its version `stored` it. */
const manifestAsStored = (
  id: string,
  stored: unknown
): ConnectorManifest | undefined => {
  if (builtIn(id) !== undefined) {
    return releaseManifest(id);
  }
  return urlConnectorIdSchema.safeParse(id).success
    ? storedManifest(id, stored)
    : undefined;
};

/**
 * The manifest of the connector `id` names: a built-in's from the
 * release, a URL-made one's from its version, as connect read it from the
 * code when it added it. Every path reads what a connector is through
 * this, so the two kinds are taken the same way. Only the manifest: a
 * version's code is run for nothing else (db/schema.ts
 * `connectorVersions`). Undefined for any other ID, and for a URL-made one
 * whose manifest this release doesn't read. Every URL-made one has a
 * version.
 */
export const manifestOf = async (
  db: D1Database,
  id: string
): Promise<ConnectorManifest | undefined> => {
  if (!urlConnectorIdSchema.safeParse(id).success) {
    return manifestAsStored(id, null);
  }
  const stored = await drizzle(db)
    .select({ manifest: connectorVersions.manifest })
    .from(connectors)
    .innerJoin(connectorVersions, eq(connectors.version, connectorVersions.id))
    .where(eq(connectors.id, id))
    .get();
  return manifestAsStored(id, stored?.manifest);
};

/**
 * The connector serving the MCP server at `url` (`mcpServerKey`), if any,
 * as the catalog names it: a built-in of this release, else a URL-made one.
 * Without a name where this release doesn't read its manifest: it holds
 * the server all the same.
 */
export const connectorAt = async (
  db: D1Database,
  url: string
): Promise<{ id: string; name?: string } | undefined> => {
  if (!URL.canParse(url)) {
    return undefined;
  }
  const native = builtInAt(url);
  if (native !== undefined) {
    return { id: native.name, name: native.title };
  }
  const held = await drizzle(db)
    .select({ id: connectors.id })
    .from(connectors)
    .where(
      and(
        eq(connectors.server, mcpServerKey(url)),
        isNotNull(connectors.version)
      )
    )
    .get();
  if (held === undefined) {
    return undefined;
  }
  const manifest = await manifestOf(db, held.id);
  return {
    id: held.id,
    ...(manifest?.title !== undefined && { name: manifest.title }),
  };
};

/** The connector `id` names, if there is one, as its row holds it. */
export const connectorRow = async (
  db: D1Database,
  id: string
): Promise<ConnectorRow | undefined> =>
  isConnectorId(id)
    ? await drizzle(db)
        .select()
        .from(connectors)
        .where(eq(connectors.id, id))
        .get()
    : undefined;

/** What a move of `row`, or its client entered again, changes (`ConnectorServer`). */
export const serverOf = (row: ConnectorRow): ConnectorServer => ({
  id: row.id,
  url: row.url,
  auth: row.auth,
  header: row.header,
  issuer: row.issuer,
  authorizationEndpoint: row.authorizationEndpoint,
  tokenEndpoint: row.tokenEndpoint,
  revocationEndpoint: row.revocationEndpoint,
  registration: row.registration,
  clientId: row.clientId,
  secretKept: row.clientSecret !== null,
});

/** Whether connector row `row` holds `server`: no move or new client came between. */
export const sameServer = (
  row: ConnectorRow | undefined,
  server: ConnectorServer
): boolean =>
  row?.url === server.url &&
  row.auth === server.auth &&
  row.header === server.header &&
  row.issuer === server.issuer &&
  row.authorizationEndpoint === server.authorizationEndpoint &&
  row.tokenEndpoint === server.tokenEndpoint &&
  row.revocationEndpoint === server.revocationEndpoint &&
  row.registration === server.registration &&
  row.clientId === server.clientId &&
  (row.clientSecret !== null) === server.secretKept;

/**
 * Whether the connector's row still holds `server`: what was read with a
 * provider read from it is that server's. Always for a provider of no
 * connector.
 */
export const stillServes = async (
  db: D1Database,
  server: ConnectorServer | undefined
): Promise<boolean> =>
  server === undefined || sameServer(await connectorRow(db, server.id), server);

/** Connector row `server` as it was read, as SQL: none moved or replaced since. */
const asIs = (server: ConnectorServer): SQL =>
  sql`${connectors.id} = ${server.id} AND ${connectors.url} = ${server.url} AND ${connectors.auth} = ${server.auth} AND ${connectors.header} IS ${server.header} AND ${connectors.issuer} IS ${server.issuer} AND ${connectors.authorizationEndpoint} IS ${server.authorizationEndpoint} AND ${connectors.tokenEndpoint} IS ${server.tokenEndpoint} AND ${connectors.revocationEndpoint} IS ${server.revocationEndpoint} AND ${connectors.registration} IS ${server.registration} AND ${connectors.clientId} IS ${server.clientId} AND (${connectors.clientSecret} IS NOT NULL) = ${server.secretKept ? 1 : 0}`;

/** That the connector's row still holds `server`, as SQL, for a write. */
export const serverStands = (server: ConnectorServer): SQL =>
  sql`EXISTS (SELECT 1 FROM ${connectors} WHERE ${asIs(server)})`;

/** A row's server at `url`, and the key its unique index takes (db/schema.ts). */
export const serverColumns = (url: string) => ({
  url,
  server: mcpServerKey(url),
});

/** A unique index refused the row: another connector has that server. */
export const isDuplicate = (error: unknown): boolean =>
  error instanceof Error &&
  [error.message, error.cause instanceof Error ? error.cause.message : ""].some(
    (message) => message.includes("UNIQUE") && message.includes("connectors")
  );

/**
 * What a connector's client secret is sealed for: the connector and the
 * issuer that issued it (2026-07-28: no client is used at another).
 */
export const secretContext = (id: string, issuer: string | null): string =>
  `connector:${id}\n${issuer ?? ""}`;

/**
 * A client an admin entered: the ID its vendor issued, and its secret,
 * which a built-in's always has (shared connectors.ts `builtInClientSchema`).
 */
export interface EnteredClient {
  id: string;
  secret: string;
}

/**
 * The key of built-in `name`'s entry in `APP_OAUTH_CLIENTS`: no app's
 * provider can be named so, and only a built-in of the release reads it.
 */
const graspClientKey = (name: string): string => `connector:${name}`;

/**
 * Grasp's own app at a vendor, the vendor's sign-in it is used at, and,
 * where the deployment's entry names it (`install`), the vendor's page
 * where the app is installed, which connect sends a person's browser to
 * right after they signed in with it, where it is installed nowhere they
 * can reach yet (credentials/oauth.ts `installLeg`).
 */
export interface GraspClient extends OAuthClientCredentials {
  pinned: PinnedSignIn;
  install?: string;
}

/**
 * Grasp's own app at the vendor of built-in `name`, as the deployment has
 * it now, with the sign-in its manifest pins: none on-prem, or before the
 * vendor approved it. An entry whose install page is off the pinned
 * issuer's host and the names under it is refused whole, as a broken
 * entry is: the page is the store's to name, the vendor the release's.
 */
export const graspClientOf = (
  env: Env,
  name: string
): GraspClient | undefined => {
  const mcp = builtIn(name)?.mcp;
  const key = graspClientKey(name);
  const client = mcp?.registration === "grasp" ? graspApp(env, key) : undefined;
  if (mcp?.oauth === undefined || client === undefined) {
    return undefined;
  }
  if (
    client.install !== undefined &&
    !atIssuersHost(client.install, mcp.oauth.issuer)
  ) {
    log.error("config.invalid", { var: "APP_OAUTH_CLIENTS", provider: key });
    return undefined;
  }
  return { ...client, pinned: mcp.oauth };
};

/**
 * What connector `id` keeps of `signIn`, its server's sign-in as it was
 * learned there (mcp-discovery.ts `discoverSignIn`), and the client
 * connect signs in as there, the one it was `given` (an admin's, its
 * secret sealed; Grasp's app, by its ID alone) or one it registered for
 * the deployment at `origin`.
 */
export const signInRow = async (
  vault: Vault,
  id: string,
  signIn: SignIn,
  origin: string,
  given?: GivenClient
) => {
  const client = await clientFor(signIn, origin, given);
  return {
    resource: signIn.resource,
    auth: "oauth",
    header: null,
    issuer: signIn.issuer,
    authorizationEndpoint: signIn.authorizationEndpoint,
    tokenEndpoint: signIn.tokenEndpoint,
    revocationEndpoint: signIn.revocationEndpoint ?? null,
    scopes: signIn.scopes,
    issParameter: signIn.issParameter,
    registration: client.registration,
    clientId: client.id,
    clientSecret:
      client.secret === undefined
        ? null
        : await vault.seal(client.secret, secretContext(id, signIn.issuer)),
    clientAuthentication: client.authentication,
  } satisfies Partial<typeof connectors.$inferInsert>;
};

/** A row's sign-in for a key in `header`: none of an OAuth server's. */
export const keyRow = (header: string) =>
  ({
    resource: null,
    auth: "header",
    header,
    issuer: null,
    authorizationEndpoint: null,
    tokenEndpoint: null,
    revocationEndpoint: null,
    scopes: null,
    issParameter: null,
    registration: null,
    clientId: null,
    clientSecret: null,
    clientAuthentication: null,
  }) satisfies Partial<typeof connectors.$inferInsert>;

/** Who a built-in's row says made it: the release, never a person. */
const builtInCreator = "release";

/** A client an admin entered for a built-in, and the admin. */
export interface EnteredBy {
  person: ConnectionPerson;
  client: EnteredClient;
}

/** Whether a built-in's `registration` takes a client the company registered. */
const takesCompanyClient = (registration: McpManifest["registration"]) =>
  registration === "client" || registration === "grasp";

/**
 * The built-in named `id`, if this release has one, refused with
 * `connection.invalid` when a client is `entered` for anything but a
 * built-in that takes one.
 */
const builtInTaking = (
  id: string,
  entered: EnteredBy | undefined
): BuiltIn | undefined => {
  const found = builtIn(id);
  if (
    entered !== undefined &&
    (found === undefined || !takesCompanyClient(found.mcp.registration))
  ) {
    throw connectionErrors.create("connection.invalid");
  }
  return found;
};

/**
 * The scopes a sign-in at a connector's server asks for: what its row
 * learned the server `offered` (mcp-discovery.ts `signInOf`: its
 * challenge's scopes, else every one its metadata lists; null for none),
 * or, where its entry names the scopes its sign-in asks for (`listed`,
 * the running release's), those of them the server offered, in the
 * entry's order, compared exactly (RFC 6749 §3.3). `undefined` where it
 * names some and the server offered none of them: no consent is asked
 * then, as one asking for none would leave the grant to the server.
 *
 * Worked out on each read, never kept: the row keeps what the server
 * offered, so a release that lists more or fewer asks for its own list
 * the next time anyone signs in, and isolates of two releases serving one
 * database each ask for their own. Nothing a row, a company or a caller
 * holds can add a scope the entry doesn't list. No row is written where
 * it is `undefined` (`builtInState`); a row that gives it, written by
 * another release, is asked about again as someone connects
 * (`offeredNow`).
 */
const askedScopes = (
  offered: string | null,
  listed: readonly string[] | undefined
): string[] | undefined => {
  const named = offered?.split(" ") ?? [];
  if (listed === undefined) {
    return named;
  }
  const asked = listed.filter((each) => named.includes(each));
  return asked.length === 0 ? undefined : asked;
};

/**
 * `provider` as a sign-in now asks for it: as it is, unless its row's
 * recorded offer holds none of the scopes its entry names
 * (`noScopeOffered`). That row, written by another release or before the
 * server offered what the entry lists, holds the server all the same, so
 * the server's offer is read again here, for this sign-in alone: at the
 * row's address, and only while its sign-in is still the one the row
 * holds (issuer, endpoints and resource), whose client it uses. The
 * listed scopes that offer holds are asked for; with none, or another
 * sign-in, it throws `connection.sign_in_unsupported`.
 *
 * Nothing is written: the row keeps what was recorded, which only a
 * sign-in's authorization request reads, and which a release without a
 * list asks for as it is. So no connection, token, tool choice or held
 * action changes for a scope, and two people connecting at once each ask
 * the server on their own. Only a connect act reads it, as discovery for
 * a new row does, never a read or a list.
 */
export const offeredNow = async <Provider extends OAuthProviderConfig>(
  provider: Provider
): Promise<Provider> => {
  if (provider.noScopeOffered !== true) {
    return provider;
  }
  const listed = builtIn(provider.id)?.mcp.scopes;
  const server = provider.connector;
  const found =
    listed === undefined || server === undefined
      ? undefined
      : await discoverSignIn(new URL(server.url));
  const scopes =
    found !== undefined &&
    found.issuer === server?.issuer &&
    found.authorizationEndpoint === server.authorizationEndpoint &&
    found.tokenEndpoint === server.tokenEndpoint &&
    found.resource === provider.tokenParams?.resource
      ? askedScopes(found.scopes, listed)
      : undefined;
  if (scopes === undefined) {
    throw connectionErrors.create("connection.sign_in_unsupported");
  }
  return { ...provider, scopes, noScopeOffered: undefined };
};

/** The parts of a connector's row that say which server and client it holds. */
type HeldRow = Pick<
  ConnectorRow,
  | "url"
  | "auth"
  | "header"
  | "registration"
  | "clientId"
  | "issuer"
  | "authorizationEndpoint"
  | "tokenEndpoint"
  | "revocationEndpoint"
>;

/** Whether `row` is for the server `mcp` names, signed in to as it says. */
const atServer = (row: HeldRow, mcp: McpManifest): boolean => {
  const { registration } = mcp;
  const header = typeof registration === "object" ? registration.header : null;
  return (
    row.url === mcpServerAddress(mcp) &&
    row.auth === (header === null ? "oauth" : "header") &&
    row.header === header
  );
};

/**
 * Whether `row` holds the server `mcp` names, signed in to as it says:
 * one that takes the company's client, with a client an admin entered;
 * one that signs in with Grasp's app, with that or with the company's,
 * which it keeps: Grasp's only while it is `grasp`, the deployment's now,
 * and either at the sign-in the release pins, where it pins one. A row
 * Grasp's app signed in for holds it only so: once the release signs the
 * connector in another way, it moves, as its connections could use no
 * client of Grasp's.
 */
export const holdsServer = (
  row: HeldRow,
  mcp: McpManifest,
  grasp: GraspClient | undefined
): boolean => {
  const { registration } = mcp;
  const companys =
    row.registration === "preregistered" &&
    (mcp.oauth === undefined || isPinned(row, mcp.oauth));
  const graspsNow =
    row.registration === "grasp" &&
    grasp !== undefined &&
    row.clientId === grasp.id &&
    isPinned(row, grasp.pinned);
  return (
    atServer(row, mcp) &&
    (registration !== "client" || companys) &&
    (registration !== "grasp" || companys || graspsNow) &&
    (row.registration !== "grasp" || graspsNow)
  );
};

/**
 * Whether built-in `mcp`'s row can be made or moved only with a client an
 * admin enters: it takes the company's, and the deployment has no app of
 * Grasp's for it, or `row` holds the company's, which only an admin
 * replaces.
 */
export const needsEnteredClient = (
  mcp: McpManifest,
  row: Pick<ConnectorRow, "registration"> | undefined,
  grasp: GraspClient | undefined
): boolean =>
  takesCompanyClient(mcp.registration) &&
  (grasp === undefined || row?.registration === "preregistered");

/**
 * The client a built-in's row is made or moved with, where it is given
 * one: the client an admin `entered`; for one that signs in with Grasp's
 * app, that app. One that needs an admin's (`needsEnteredClient`) and is
 * given none throws `connection.client_required`.
 */
const givenClient = (
  { mcp }: BuiltIn,
  row: ConnectorRow | undefined,
  entered: EnteredBy | undefined,
  grasp: GraspClient | undefined
): GivenClient | undefined => {
  if (entered !== undefined) {
    return enteredClient(entered.client, mcp.oauth);
  }
  if (needsEnteredClient(mcp, row, grasp)) {
    throw connectionErrors.create("connection.client_required");
  }
  return grasp === undefined
    ? undefined
    : { registration: "grasp", id: grasp.id, pinned: grasp.pinned };
};

/**
 * The sign-in a built-in's row is made or moved with: a key's header, or
 * the server's sign-in learned there, with the client it is given
 * (`givenClient`), or else one connect registers, for the deployment at
 * `origin`. Throws `connection.sign_in_unsupported` where its entry names
 * the scopes its sign-in asks for and the server offers none of them
 * (`askedScopes`): before any client is registered, and before the row
 * is written or moved, so a refusal leaves the row and every connection
 * it holds as they were, and the next connection learns the server's
 * offer again.
 */
const builtInState = async (
  env: Env,
  found: BuiltIn,
  row: ConnectorRow | undefined,
  origin: string | undefined,
  entered: EnteredBy | undefined,
  grasp: GraspClient | undefined
) => {
  const { name, mcp } = found;
  const { registration } = mcp;
  if (typeof registration === "object") {
    return keyRow(registration.header);
  }
  const given = givenClient(found, row, entered, grasp);
  const vault = await vaultFor(env);
  if (vault === undefined || origin === undefined) {
    throw connectionErrors.create("connection.provider_unavailable");
  }
  const signIn = await discoverSignIn(new URL(mcpServerAddress(mcp)), given);
  if (askedScopes(signIn.scopes, mcp.scopes) === undefined) {
    throw connectionErrors.create("connection.sign_in_unsupported");
  }
  return await signInRow(vault, name, signIn, new URL(origin).origin, given);
};

type BuiltInState = Awaited<ReturnType<typeof builtInState>>;

/**
 * The event of an admin's client entered for built-in `name`: its
 * connector the target, the client's ID in its detail, never its secret.
 */
const clientEntered = (
  { person, client }: EnteredBy,
  { name, mcp }: BuiltIn
): AuditEntry => ({
  actor: actorOf(person),
  action: "connector.client_entered",
  target: { type: "connector", id: name },
  detail: { connector: name, host: new URL(mcp.url).host, clientId: client.id },
});

/**
 * Writes a built-in's first row, with its sign-in `state`, unless another
 * connection's came first: with an admin's client `entered`, its event in
 * the same transaction, recorded only with the row it makes. An entered
 * client another admin's beat to it throws `connection.client_changed`:
 * theirs stands, and this one is said not to.
 */
const firstRow = async (
  env: Env,
  found: BuiltIn,
  state: BuiltInState,
  entered: EnteredBy | undefined
): Promise<void> => {
  const { name, mcp } = found;
  const insert = drizzle(env.DB)
    .insert(connectors)
    .values({
      id: name,
      ...serverColumns(mcpServerAddress(mcp)),
      ...state,
      createdBy: builtInCreator,
      createdAt: new Date(),
    })
    .onConflictDoNothing({ target: connectors.id });
  if (entered === undefined) {
    const written = await insert;
    if (written.meta.changes > 0) {
      log.info("connect.built_in_prepared", {
        connector: name,
        ...(state.registration !== null && {
          registration: state.registration,
        }),
      });
    }
    return;
  }
  const recorded = await recordEventIf(
    env,
    clientEntered(entered, found),
    {
      from: oneRow,
      where: sql`NOT EXISTS (SELECT 1 FROM ${connectors} WHERE ${connectors.id} = ${name})`,
    },
    [insert]
  );
  if (!recorded) {
    throw connectionErrors.create("connection.client_changed");
  }
};

/**
 * The event of moving built-in `found`'s row from `row`: the release's,
 * or, with a client `entered`, the admin's, who entered it for the server
 * it moves to; or, where the row holds that server already, the admin's
 * client entered in place of the one it holds.
 */
const moveEvent = (
  found: BuiltIn,
  row: ConnectorRow,
  entered: EnteredBy | undefined
): AuditEntry => {
  const { name, mcp } = found;
  if (entered !== undefined && atServer(row, mcp)) {
    return clientEntered(entered, found);
  }
  return {
    actor: entered === undefined ? { type: "system" } : actorOf(entered.person),
    action: "connector.moved",
    target: { type: "connector", id: name },
    detail: {
      connector: name,
      from: row.url,
      url: mcpServerAddress(mcp),
      ...(entered !== undefined && { clientId: entered.client.id }),
    },
  };
};

/**
 * Moves built-in `id`'s row from `row`, as it was read, to sign-in
 * `state` at `url`, with `event`, its connections with it: whether it
 * moved. Each write holds only while the row is as read, client
 * included, so a move or client made at once by another connection
 * stands, and a connection made after it keeps its tokens.
 *
 * Its connections were made with the sign-in it moves from, so they move
 * with it in one write: each still active must be connected again, and
 * every token kept for any of them goes, owed revokes' copies included,
 * so none ever reaches the new server, its issuer or another client. Their
 * grants at the old issuer are left as they are. Its sign-ins under way go
 * too: one that comes back finds no flow, and one already exchanging its
 * code keeps nothing (credentials/oauth.ts `flowStands`).
 */
const moveRow = async (
  env: Env,
  id: string,
  url: string,
  row: ConnectorRow,
  state: BuiltInState,
  event: AuditEntry
): Promise<boolean> => {
  const db = drizzle(env.DB);
  // Its secret as read too, sealed anew each time it is entered: of two
  // admins entering one client ID at once, one secret stands.
  const asFound = sql`${asIs(serverOf(row))} AND ${connectors.clientSecret} IS ${row.clientSecret}`;
  const unmoved = exists(db.select().from(connectors).where(asFound));
  const ofIt = and(
    eq(connections.serverKind, "connector"),
    eq(connections.server, id)
  );
  const itsConnections = db
    .select({ id: connections.id })
    .from(connections)
    .where(ofIt);
  const active = and(ofIt, eq(connections.status, "active"));
  const tokensOfIt = inArray(connectionTokens.connectionId, itsConnections);
  const owedOfIt = inArray(tokenRevocations.connectionId, itsConnections);
  const heldOfIt = inArray(pendingActions.connectionId, itsConnections);
  const choicesOfIt = inArray(
    connectionToolChoices.connectionId,
    itsConnections
  );
  // Its tokens and owed revokes were the old sign-in's: none goes to the
  // new one. Nor does its connections' kept tool list, read there, nor
  // any action held on its connections, whose saved
  // input was meant for the old server: each is dropped with its key
  // spent as a disconnect's drop spends it (calls/held-deletions.ts), so it is
  // never confirmed there once its person signs in again. An owed revoke
  // ends given up, the grant it held still live at the old server, for
  // the company's admins to revoke there by hand
  // (credentials/revocations-by-hand.ts). The event comes first in the move's
  // transaction, its counts over the rows the move then changes.
  return await recordEventIf(
    env,
    event,
    {
      from: connectors,
      where: asFound,
      counted: {
        needsReauth: sql`SELECT count(*) FROM ${connections} WHERE ${active}`,
        tokensDropped: sql`SELECT count(*) FROM ${connectionTokens} WHERE ${tokensOfIt}`,
        revokesGivenUp: sql`SELECT count(*) FROM ${tokenRevocations} WHERE ${owedOfIt}`,
        heldDropped: sql`SELECT count(*) FROM ${pendingActions} WHERE ${heldOfIt}`,
        choicesCleared: sql`SELECT count(*) FROM ${connectionToolChoices} WHERE ${choicesOfIt}`,
      },
    },
    [
      db.delete(oauthFlows).where(and(eq(oauthFlows.provider, id), unmoved)),
      ...heldDeletions(env, sql`${and(heldOfIt, unmoved)}`, "connector.moved"),
      giveUpOwed(db, sql`${and(owedOfIt, unmoved)}`, "moved"),
      db.delete(tokenRevocations).where(and(owedOfIt, unmoved)),
      db.delete(connectionTokens).where(and(tokensOfIt, unmoved)),
      db
        .delete(connectionTools)
        .where(
          and(inArray(connectionTools.connectionId, itsConnections), unmoved)
        ),
      // What each tool may do was chosen for the tools of the server it
      // moved from: chosen again for those of the server it moves to.
      db.delete(connectionToolChoices).where(and(choicesOfIt, unmoved)),
      db
        .update(connections)
        .set({
          toolListReadAt: null,
          toolListFreshUntil: null,
          toolListProtocolVersion: null,
          toolListTriedAt: null,
        })
        .where(and(ofIt, unmoved)),
      db
        .update(connections)
        .set({ status: "needs_reauth", updatedAt: new Date() })
        .where(and(active, unmoved)),
      db
        .update(connectors)
        .set({ ...serverColumns(url), ...state })
        .where(asFound),
    ]
  );
};

/**
 * Whether connector row `server` is at the address its entry names in
 * the running release: always for one made from a URL, whose row is made
 * for its one address, and for no connector at all; for a built-in,
 * while no release has moved its server or changed the settings in its
 * address since the row was written. A comparison of the one stored fact,
 * the row's address, with the running release's entry, as `isPinned` is
 * of its sign-in, `holdsServer` of its server and
 * `takesFields` (credentials/providers.ts) of a connection's fields: no read
 * writes on its answer, as isolates of two releases may serve one database at
 * once during a rollout or after a move back, and each would otherwise undo
 * the other's connections. Only someone connecting moves the row
 * (`prepareBuiltIn`).
 */
export const atItsAddress = (
  server: Pick<ConnectorServer, "id" | "url"> | undefined
): boolean => {
  const found = server === undefined ? undefined : builtIn(server.id);
  return found === undefined || server?.url === mcpServerAddress(found.mcp);
};

/**
 * Of connectors `ids`, the built-ins whose row is not at the address their
 * entry names in the running release (`atItsAddress`): one read for them
 * all, none for a connector made from a URL. Their connections are to be
 * connected again, and are shown so (`shownStatus`), while their rows
 * keep what they hold for whichever release reads them.
 */
export const offAddress = async (
  db: D1Database,
  ids: Iterable<string>
): Promise<Set<string>> => {
  const ofRelease = [...new Set(ids)].filter((id) => builtIn(id) !== undefined);
  if (ofRelease.length === 0) {
    return new Set();
  }
  const rows = await drizzle(db)
    .select({ id: connectors.id, url: connectors.url })
    .from(connectors)
    .where(
      sql`${connectors.id} IN (SELECT value FROM json_each(${JSON.stringify(ofRelease)}))`
    );
  return new Set(rows.filter((row) => !atItsAddress(row)).map(({ id }) => id));
};

/**
 * A connection's status as stored, but `needs_reauth` for an active one
 * whose connector is `offAddress`: what it is for the running release,
 * which calls nothing at its row's address. Stored, it changes only when
 * someone connects again, which moves the row (`prepareBuiltIn`).
 */
export const shownStatus = <Status extends string>(
  status: Status,
  off: boolean
): Status | "needs_reauth" =>
  status === "active" && off ? "needs_reauth" : status;

/**
 * Makes or moves the row of built-in `id` before someone connects it, so
 * its sign-in is the one of the server its manifest names now: a key's
 * header, or the server's sign-in learned and connect registered there
 * for the deployment at `origin`, as for a server an admin adds. Nothing
 * for any other connector, or one whose row is for that server already.
 *
 * One that signs in with a client each company registers at its vendor
 * (`registration: "client"`) is registered nowhere: its row is made or
 * moved only with the client an admin `entered`, its secret sealed, and
 * the event says who; without one, it throws `connection.client_required`.
 * A client entered where the row holds the server already takes the
 * place of the one it holds, as a move does (`moveRow`): everyone signed
 * in through the one it replaces signs in again. One entered as another
 * admin's made or replaced the row throws `connection.client_changed`.
 *
 * One that signs in with Grasp's app (`registration: "grasp"`) is made or
 * moved with it where the deployment has it (`graspClientOf`), and moved
 * again when Grasp replaces that app with another, as its connections'
 * tokens are the old app's: without it, or once its row holds the
 * company's client, it is as one that takes the company's client.
 *
 * Two first connections at once of one connect registers may each
 * register, but one row is written, or moved from the URL it was made
 * for, and both use it: the other's client is never used. Throws
 * `connection.connector_exists` when another built-in holds the server,
 * and `connection.provider_unavailable` for a sign-in at the server
 * without an origin to return to.
 */
export const prepareBuiltIn = async (
  env: Env,
  id: string,
  origin?: string,
  entered?: EnteredBy
): Promise<void> => {
  const found = builtInTaking(id, entered);
  if (found === undefined) {
    return;
  }
  const row = await connectorRow(env.DB, id);
  const grasp = graspClientOf(env, id);
  if (
    row !== undefined &&
    holdsServer(row, found.mcp, grasp) &&
    entered === undefined
  ) {
    return;
  }
  const state = await builtInState(env, found, row, origin, entered, grasp);
  try {
    if (row === undefined) {
      await firstRow(env, found, state, entered);
      return;
    }
    const moved = await moveRow(
      env,
      id,
      mcpServerAddress(found.mcp),
      row,
      state,
      moveEvent(found, row, entered)
    );
    if (moved) {
      log.info("connect.built_in_prepared", {
        connector: id,
        ...(state.registration !== null && {
          registration: state.registration,
        }),
      });
    } else if (entered !== undefined) {
      throw connectionErrors.create("connection.client_changed");
    }
  } catch (error) {
    if (isDuplicate(error)) {
      throw connectionErrors.create("connection.connector_exists");
    }
    throw error;
  }
};

/**
 * The account of a connection to a connector: an MCP server's sign-in
 * names none connect can check, so it is the connection's owner's
 * (`ownerOf`). One person's own connection to a connector, or the
 * company's shared one, is then always the same account, and connecting
 * again reconnects it in place (credentials/oauth.ts `reconnect`). Nothing
 * reads a reader list by it (core's `personalAccounts` counts only the
 * suites').
 */
const ownAccount = (owner: string): ProviderAccount => ({
  id: owner,
  name: null,
  email: null,
});

/**
 * The one address the server `mcp` names is reached at through the
 * company network (network/company-network.ts), its URL's origin, when its
 * manifest says it is inside the company's network; none otherwise.
 */
export const networkAddressOf = (mcp: McpManifest): string | undefined =>
  mcp.network === "company" ? new URL(mcp.url).origin : undefined;

/**
 * Whether the server at `url` lists its tools for `key` in `header`,
 * asked the connection's way out (`send`). Throws
 * `connect.server_unsupported` for a server that speaks no protocol
 * version connect does: no key would help.
 */
const keyWorks = async (
  url: string,
  header: string,
  key: string,
  send: Outbound
): Promise<boolean> => {
  const server = modernMcpServer(url, async (request) => {
    const headers = new Headers(request.headers);
    headers.set(header, key);
    return await send(new Request(request, { headers, redirect: "manual" }));
  });
  try {
    await server.list(maxListedTools);
    return true;
  } catch (error) {
    if (error instanceof McpError && error.version === "unsupported") {
      throw connectErrors.create("connect.server_unsupported");
    }
    if (error instanceof McpError) {
      return false;
    }
    throw error;
  } finally {
    // After the answer: nothing more goes in its session.
    waitUntil(server.close());
  }
};

/**
 * The client connector row `row` signs in as at `issuer`, as `clientId`,
 * read for each request with the deployment's `Env` then. Grasp's app, with
 * its secret as the deployment has it then, and only while it is the app
 * the row holds, whose tokens its connections have, and the row's issuer
 * and endpoints, which the request goes to, are those this release pins:
 * none once Grasp removed or replaced it, or for a row written for
 * another sign-in. Any other, the row's own, its secret opened
 * here: none for a confidential client whose secret can't be opened.
 */
const rowClient = async (
  env: Env,
  row: ConnectorRow,
  issuer: string,
  clientId: string
): Promise<(now: Env) => OAuthClientCredentials | undefined> => {
  if (row.registration === "grasp") {
    return (now) => {
      const grasp = graspClientOf(now, row.id);
      return grasp?.id === clientId && isPinned(row, grasp.pinned)
        ? { id: grasp.id, secret: grasp.secret }
        : undefined;
    };
  }
  const vault = await vaultFor(env);
  let secret: string | undefined;
  try {
    secret =
      row.clientSecret === null || vault === undefined
        ? undefined
        : await vault.open(row.clientSecret, secretContext(row.id, issuer));
  } catch (error) {
    log.error("vault.open_failed", errorFields(error));
  }
  const client =
    row.clientAuthentication === "none" || secret !== undefined
      ? { id: clientId, secret: secret ?? "" }
      : undefined;
  return () => client;
};

/**
 * `row` as a provider connect signs in to, at the server its row holds
 * the sign-in of, reached as its manifest's `mcp` says.
 */
const providerOf = async (
  env: Env,
  row: ConnectorRow,
  mcp: McpManifest
): Promise<ProviderConfig | undefined> => {
  if (row.auth === "header") {
    const { header } = row;
    if (header === null) {
      return undefined;
    }
    return {
      kind: "api_key",
      id: row.id,
      server: row.id,
      connector: serverOf(row),
      credential: (key) => headerCredential(header, key),
      account: async (key, owner, send) =>
        (await keyWorks(row.url, header, key, send)) ? ownAccount(owner) : null,
      companyNetwork: networkAddressOf(mcp),
    };
  }
  const {
    issuer,
    authorizationEndpoint,
    tokenEndpoint,
    clientId,
    clientAuthentication,
  } = row;
  if (
    issuer === null ||
    authorizationEndpoint === null ||
    tokenEndpoint === null ||
    clientId === null ||
    clientAuthentication === null
  ) {
    return undefined;
  }
  // Off the sign-in its manifest pins, no client goes with any request.
  const offPin = mcp.oauth !== undefined && !isPinned(row, mcp.oauth);
  const client = offPin
    ? undefined
    : await rowClient(env, row, issuer, clientId);
  const scopes = askedScopes(row.scopes, mcp.scopes);
  return {
    kind: "oauth",
    id: row.id,
    server: row.id,
    connector: serverOf(row),
    pinned: false,
    isTenant: (tenant) => tenant === "",
    authorizationEndpoint: () => authorizationEndpoint,
    tokenEndpoint: () => tokenEndpoint,
    ...(row.revocationEndpoint === null
      ? {}
      : { revocationEndpoint: row.revocationEndpoint }),
    // The vendor's, whoever's client signs in there.
    invalidGrantErrors: mcp.oauth?.invalidGrantErrors,
    scopes: scopes ?? [],
    ...(scopes === undefined && { noScopeOffered: true }),
    ...(mcp.scopes !== undefined && { grantWithin: new Set(mcp.scopes) }),
    scopeSeparator: " ",
    // The release's own for a built-in, never a stored manifest's, before
    // RFC 8707's: every token is asked for this server alone.
    authorizationParams: () => ({
      ...builtIn(row.id)?.mcp.oauth?.authorizationParams,
      resource: row.resource ?? row.url,
    }),
    tokenParams: { resource: row.resource ?? row.url },
    issuer: { id: issuer, inAnswers: row.issParameter === true },
    clientAuthentication,
    client: (now) => client?.(now),
    ...(offPin && {
      offPin: needsEnteredClient(mcp, row, graspClientOf(env, row.id))
        ? "connection.client_reentry_required"
        : "connection.provider_unavailable",
    }),
    // Grasp's app names the relay; any other client this deployment's
    // own callback.
    ...(row.registration !== "grasp" && { ownCallback: true }),
    account: async (_tokens, _tenant, _client, owner) =>
      await Promise.resolve(ownAccount(owner)),
  };
};

/**
 * Client connector `id`'s provider as `manifest`, one of its versions',
 * declares its sign-in: how it is signed in to, and in which header its
 * key goes. None for a version that doesn't sign in with an API key,
 * which v1 never keeps.
 */
export const clientProviderOf = (
  id: string,
  manifest: ConnectorManifest
): ApiKeyProviderConfig | undefined => {
  const provider =
    manifest.signIn === undefined
      ? undefined
      : appProvider({
          provider: id,
          server: id,
          signIn: manifest.signIn,
          hosts: manifest.hosts,
        });
  // Its account lookup is its builder's to write, so what it answers
  // proves no person's own account: an admin connects it for the
  // organization, refused as a person's own before its key is sent.
  return provider?.kind === "api_key"
    ? { ...provider, sharedOnly: true }
    : undefined;
};

/** A connector's row, and its version's manifest as stored. */
interface StoredConnector {
  row: ConnectorRow | null;
  manifest: unknown;
}

/**
 * The provider `id` names: a suite, an admin connection's, an app of this
 * release (`providerFor`), a client's connector by the sign-in its live
 * version declares (`liveClientManifest`), or a connector made from a URL:
 * as `stored`, where it was read with its connection (credentials/tokens.ts
 * `connectionAt`).
 */
export const providerConfigFor = async (
  env: Env,
  id: string,
  stored?: StoredConnector
): Promise<ProviderConfig | undefined> => {
  const known = providerFor(id);
  if (known !== undefined) {
    return known;
  }
  // Its own provider, by its ID: signed in to, and its key sent, as its
  // live version declares, which an admin approved. None while it has
  // none, as for an app a release no longer has. It names the version
  // whose sign-in it is, which a key it checks is kept only while live.
  if (clientConnectorIdSchema.safeParse(id).success) {
    const live = await liveClientManifest(env, id);
    if (live === undefined || "refused" in live) {
      return undefined;
    }
    const provider = clientProviderOf(id, live.manifest);
    return provider === undefined
      ? undefined
      : { ...provider, liveVersion: live.release };
  }
  const [row, manifest] =
    stored === undefined
      ? await Promise.all([connectorRow(env.DB, id), manifestOf(env.DB, id)])
      : [stored.row, manifestAsStored(id, stored.manifest)];
  const mcp = manifest?.mcp;
  return !row || mcp === undefined
    ? undefined
    : await providerOf(env, row, mcp);
};

/**
 * Seals again, with the current key, the client secrets a rotated key
 * sealed, as `resealTokens` does for tokens. The clock calls it.
 */
export const resealConnectorSecrets = async (env: Env): Promise<void> => {
  const vault = await vaultFor(env);
  if (vault?.sealedWithPrevious === undefined) {
    return;
  }
  const db = drizzle(env.DB);
  const rows = await db
    .select()
    .from(connectors)
    .where(like(connectors.clientSecret, vault.sealedWithPrevious))
    .limit(resealBatchSize);
  for (const { id, issuer, clientSecret } of rows) {
    if (clientSecret === null) {
      continue;
    }
    const context = secretContext(id, issuer);
    try {
      // oxlint-disable-next-line no-await-in-loop -- a small batch, in turn
      const secret = await vault.open(clientSecret, context);
      // oxlint-disable-next-line no-await-in-loop -- a small batch, in turn
      const sealed = await vault.seal(secret, context);
      // oxlint-disable-next-line no-await-in-loop -- a small batch, in turn
      await db
        .update(connectors)
        .set({ clientSecret: sealed })
        .where(
          and(eq(connectors.id, id), eq(connectors.clientSecret, clientSecret))
        );
    } catch (error) {
      // Changed at rest: its sign-in fails closed until an admin adds the
      // server again; the rest go on.
      log.error("vault.open_failed", errorFields(error));
    }
  }
};
