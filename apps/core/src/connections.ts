import { compilerVersion } from "@grasp-os/compiler";
import {
  mcpConnectorEntry,
  mcpConnectorSource,
  urlConnectorFields,
} from "@grasp-os/compiler/connector-source";
import { mcpManifestSchema } from "@grasp-os/runtime/connector";
import type {
  Agent,
  AgentApp,
  AgentDetails,
  AgentDocument,
  AgentWake,
  OwnAgentsUsage,
} from "@grasp-os/shared/agents";
import { isUnderAppsDomain } from "@grasp-os/shared/app-addresses";
import { actorOf } from "@grasp-os/shared/audit";
import { deploymentConfig } from "@grasp-os/shared/config";
import {
  addConnectorSchema,
  builtInClientSchema,
  blockConnectorToolsSchema,
  catalogLogoPath,
  catalogLogoRequestSchema,
  catalogSourceSchema,
  appProviderSchema,
  connectErrors,
  connectionErrors,
  connectionCallbackPath,
  connectionScopeSchema,
  connectorClientMetadataPath,
  connectorIdSchema,
  blockSuiteToolsSchema,
  connectionToolChoicesRequestSchema,
  connectorRequestSchema,
  connectorSuggestionSchema,
  connectorToolsRequestSchema,
  isInstallState,
  publicServerUrlSchema,
  suiteToolsRequestSchema,
  releaseNameSchema,
  returnPathMaxLength,
  websiteSchema,
} from "@grasp-os/shared/connect";
import type {
  AppRequest,
  AppRequestInput,
  CatalogEntry,
  CatalogSource,
  ConnectionScope,
  CatalogTool,
  ConsentAsked,
  ConnectionPerson,
  ConnectionSummary,
  ConnectionsApi,
  ConnectionToolChoices,
  ConnectorTools,
  FlowFinished,
  InstalledAccounts,
  InstallReturn,
  ServerCheck,
  SuggestionState,
  ServerSearch,
  ListedConnection,
  RevocationToDo,
  OfferedCatalog,
  SharedMailboxSetting,
  SharedSyncPlaces,
  ConnectionAudienceSetting,
  ToolClassSetting,
} from "@grasp-os/shared/connect";
import type { SignInConfig } from "@grasp-os/shared/deployment-config";
import { authErrors, requestErrors } from "@grasp-os/shared/errors";
import type { CodedError } from "@grasp-os/shared/errors";
import { connectionIdSchema } from "@grasp-os/shared/ids";
import { errorFields, log } from "@grasp-os/shared/log";
import { permissionErrors } from "@grasp-os/shared/permissions";
import { platformChangeSchema } from "@grasp-os/shared/platform-change";
import {
  guestRole,
  isAdmin,
  requireAdmin,
  roleErrors,
} from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import type { StephenReach } from "@grasp-os/shared/stephen-reach";
import { waitUntil } from "cloudflare:workers";
import { and, eq, ne } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import { listAgentApps, setAgentApp } from "./agent-app-access.ts";
import {
  adoptAgent,
  changeAgent,
  declineAgent,
  listOfferedAgents,
  offerOwnAgent,
  listAgentDetails,
  listOwnAgents,
  deleteAgent,
  makeAgent,
  makeOwnAgent,
  readAgentDetails,
  setAgentPaused,
  setAgentReach,
  setAgentToolClass,
} from "./agent-builder.ts";
import {
  addAgentDocument,
  listAgentDocuments,
  removeAgentDocument,
} from "./agent-documents.ts";
import { ownAgentsUsage } from "./agent-usage.ts";
import {
  deleteAgentWake,
  makeAgentWake,
  setAgentWakePaused,
} from "./agent-wakes.ts";
import {
  auditedBatch,
  keepAuditEvent,
  outboxedIfChanged,
} from "./audit-outbox.ts";
import { providerIds, signInConfig } from "./auth/config.ts";
import { identify, memberOf as memberOfUser } from "./auth/identity.ts";
import { eraseCaptures } from "./brain/origins.ts";
import { fenceDisconnect } from "./brain/sync.ts";
import { listAppRequests, requestApp } from "./catalog-requests.ts";
import {
  readConnectionAudiences,
  recheckConnectionSources,
  setConnectionAudience,
} from "./connection-audiences.ts";
import { mayHoldCapturesOf } from "./connection-capture-key.ts";
import { connectionOwnersOf } from "./connection-owners.ts";
import { adminReaches } from "./console-signed.ts";
import {
  accounts,
  hiddenConnectors,
  members,
  users,
} from "./db/core/schema.ts";
import { inList } from "./db/d1.ts";
import { errorResponse } from "./errors.ts";
import { spendMonth } from "./model-spend.ts";
import { nativeTenants } from "./native-tool-classes.gen.ts";
import {
  relayedAuthorizationUrl,
  startOAuthConnection,
} from "./oauth-relay.ts";
import { PlatformBoundError, platformRunner } from "./platform-sandbox.ts";
import { CoreRpcTarget } from "./rpc-target.ts";
import { SandboxUnavailableError } from "./sandboxed.ts";
import { withPerson } from "./session-check.ts";
import type { SessionCheck } from "./session-check.ts";
import { pointSharedMailbox, readSharedMailboxes } from "./shared-mailboxes.ts";
import {
  closeOnDisconnect,
  eraseBrainReads,
  mayHoldReadsOf,
} from "./shared-reads.ts";
import {
  claimConnectedTokens,
  rememberPersonalAccount,
} from "./source-readers.ts";
import { routeMember } from "./staff-audit.ts";
import {
  readStephenReach,
  setStephenPlace,
  setStephenReach,
} from "./stephen-reach.ts";
import { pickSyncPlaces, readSyncPlaces } from "./sync-picks.ts";
import {
  allowReadToolsAs,
  anyMailboxPointed,
  classesOnIn,
  consentAsked,
  readToolClasses,
  setToolChoicesAs,
  setToolClass,
  withClassesOff,
  withdrawReadsChangedSince,
} from "./tool-classes.ts";

// Connecting accounts, as core's part in it: the signed-in person's API
// over `/rpc`, and the callback the provider sends the browser back to.
// Everything else is connect's: the flow's state and PKCE verifier, and the
// tokens, which never come to core (threat model R1). Core says who the
// person is, read from their session on each request, and where the
// deployment is (its origin and its tenant at the provider, both from
// deployment config, never from a request).

/** What the compiler's `connector` target answers (@grasp-os/compiler). */
const connectorBuildSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), code: z.string() }),
  z.object({ ok: z.literal(false), refusals: z.array(z.string()) }),
]);

/**
 * What the frontend sends to start: checked here, as it came over the
 * wire. A native suite (`isSuiteProvider`), or a connector: a built-in by its
 * name, or one made from a URL by its ID.
 */
const startRequestSchema = z.strictObject({
  provider: connectorIdSchema,
  scope: connectionScopeSchema,
  returnTo: z.string().default("/"),
  /** An admin's client for a built-in that needs one: connect checks both. */
  client: builtInClientSchema.optional(),
});
type StartRequest = Parameters<ConnectionsApi["start"]>[0];

/**
 * What the frontend sends to add or change where Grasp's app at a
 * connection's vendor is installed: the connection, and the page on this
 * deployment to come back to, which `onOrigin` holds to it.
 */
const startInstallRequestSchema = z.strictObject({
  connectionId: connectionIdSchema,
  returnTo: z.string(),
});

/**
 * What the frontend sends to connect with what the person typed, one of
 * them: a key, for a connector or a native app, or a login app's fields
 * by name; and a native app's host for each of its host templates. The
 * key's own form, which fields a login takes and whether each host fits
 * its template are connect's to check.
 */
const connectWithKeyRequestSchema = z
  .strictObject({
    source: z.enum(["native", "connector"]),
    provider: connectorIdSchema,
    scope: connectionScopeSchema,
    key: z.string().optional(),
    fields: z.record(z.string(), z.string()).optional(),
    hosts: z.record(z.string(), z.string()).optional(),
    returnTo: z.string().default("/"),
  })
  .refine(({ key, fields }) => (key === undefined) !== (fields === undefined));
type ConnectWithKeyRequest = Parameters<ConnectionsApi["connectWithKey"]>[0];

/**
 * Whether `host`, as typed for an app's own server, is this deployment's:
 * its own address or a name under it, or under the domain its Apps are
 * served from. Only core knows them; connect refuses the platform's own
 * zones, and everything else a vendor's server can't be, for every
 * deployment alike (runtime's connector/hosts.ts). A typed host is ASCII
 * as connect takes it, so compared in lower case.
 */
const isOwnHost = (
  env: Pick<Env, "APPS_ORIGIN">,
  origin: string,
  host: string
): boolean => {
  const name = host.toLowerCase();
  const own = new URL(origin).hostname;
  return (
    name === own ||
    name.endsWith(`.${own}`) ||
    (env.APPS_ORIGIN !== undefined && isUnderAppsDomain(env.APPS_ORIGIN, name))
  );
};

/**
 * The person as connect needs them: who, their role, and the accounts they
 * sign in with (a personal connection must be to one of them), read now.
 * Entra accounts by their object ID, which is the same for every app in
 * the tenant; Google ones by their subject.
 */
export const personOf = async (
  env: Env,
  {
    userId,
    role,
    staff,
    email,
  }: Pick<Identity, "userId" | "role" | "staff" | "email">
): Promise<ConnectionPerson> => {
  const signIns = await drizzle(env.DB)
    .select({
      providerId: accounts.providerId,
      accountId: accounts.accountId,
      oid: accounts.oid,
    })
    .from(accounts)
    .where(eq(accounts.userId, userId));
  const accountsOf: ConnectionPerson["accounts"] = [];
  for (const { providerId, accountId, oid } of signIns) {
    if (providerId === providerIds.entra && oid !== null) {
      accountsOf.push({ provider: "microsoft", subject: oid });
    } else if (providerId === providerIds.google) {
      accountsOf.push({ provider: "google", subject: accountId });
    }
  }
  return { userId, role, staff, email, accounts: accountsOf };
};

/**
 * The member `userId` as core's decisions take them (`identity`, as a
 * session would give it, with only what a decision reads) and as connect
 * names them (`person`), while they are a member; null otherwise.
 */
export const memberOf = async (
  env: Env,
  userId: string
): Promise<{ identity: Identity; person: ConnectionPerson } | null> => {
  const [member, [user]] = await Promise.all([
    memberOfUser(env, userId),
    drizzle(env.DB)
      .select({ email: users.email, name: users.name })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1),
  ]);
  if (member === undefined || user === undefined) {
    return null;
  }
  const identity: Identity = {
    userId,
    email: user.email,
    name: user.name,
    role: member.role,
    teams: [],
    // Grasp's staff too, as the admin they are here (auth/identity.ts).
    staff: member.staff,
    expiresAt: new Date().toISOString(),
  };
  return { identity, person: await personOf(env, identity) };
};

/** Rechecks open pages in the background, retried by Connect's outbox. */
const recheckPersonalDisconnect = async (
  env: Env,
  connectionId: string
): Promise<void> => {
  try {
    await recheckConnectionSources(env, [connectionId]);
  } catch (error) {
    log.warn("app.access_revocation_failed", errorFields(error));
  }
};

/**
 * Erases what the Brain kept through `connectionId` (connection-
 * capture.ts) once `person` disconnected it, in the background
 * (`waitUntil`), when it is their own connection of a kind capture keeps
 * reads from (`mayHoldCapturesOf`). The disconnect never waits on it: should it
 * fail, it is logged, and the drain of connect's audit outbox erases them
 * before the disconnect's event leaves it (capture-erasures.ts), which
 * also records the erasure. Until it ran, a read under way may still land
 * in the connection's group, and goes with it.
 */
const eraseCapturesSoon = async (
  env: Env,
  person: ConnectionPerson,
  connectionId: string
): Promise<void> => {
  try {
    const [owner] = await connectionOwnersOf(env, [connectionId]);
    if (owner !== undefined && mayHoldCapturesOf(owner, person.userId)) {
      await eraseCaptures(env, person.userId, connectionId);
    }
  } catch (error) {
    log.warn("connection.captures_not_erased_yet", {
      connectionId,
      ...errorFields(error),
    });
  }
};

/**
 * Whether `provider` is one of this release's suites: its connector pins
 * its sign-in to the organization's own tenant (`nativeTenants`, from
 * runtime/connector's `isSuite`), so connections to it are native and
 * pinned to that tenant.
 */
export const isSuiteProvider = (provider: string): boolean =>
  Object.hasOwn(nativeTenants, provider);

/**
 * The organization's tenant at `provider`, from the sign-in config: its
 * own of the kind the provider's connector pins its sign-in to
 * (`nativeTenants`), its Entra tenant ID or its hosted domain; none for a
 * provider whose sign-in isn't pinned.
 */
export const tenantOf = (
  config: SignInConfig,
  provider: string
): string | undefined => {
  const tenants = {
    guid: config.entra?.tenantId,
    domain: config.google?.hostedDomain,
  };
  const kind = Object.hasOwn(nativeTenants, provider)
    ? nativeTenants[provider]
    : undefined;
  return kind === undefined ? undefined : tenants[kind];
};

/**
 * `path` as a URL on `origin`, or `undefined` when it would lead anywhere
 * else: another origin (`//evil.test`, `/\evil.test`, and tabs or newlines
 * the URL parser drops), another scheme, or a fragment. What the browser is
 * sent back to comes only from here, so the callback is no open redirect.
 */
export const onOrigin = (origin: string, path: string): URL | undefined => {
  if (!path.startsWith("/") || path.length > returnPathMaxLength) {
    return undefined;
  }
  try {
    const url = new URL(path, origin);
    // `/.//evil.test` resolves to the path `//evil.test`, which a browser
    // would take for another host if it were ever used as a path again.
    const safe =
      url.origin === origin &&
      url.hash === "" &&
      !url.pathname.startsWith("//");
    return safe ? url : undefined;
  } catch {
    return undefined;
  }
};

// Which catalog entries are offered: every one, but those an admin hid
// (`hidden_connectors`). Core decides it, as the only caller that starts a
// flow at connect: a hidden entry isn't listed to anyone but admins, and
// starting to connect it is refused and recorded, whoever asks. Hiding
// never touches a connection already made; disconnecting it is separate.
// Such a connection goes on as before: permissions on it are still
// requested and granted (a blueprint copy's requests included), since
// hiding is about what people connect, not what is connected. But one that
// needs reconnecting (`needs_reauth`) can't be until the entry is offered
// again, as reconnecting starts a flow.

/** The connector a page names by its ID, as it came over the wire. */
const connectorNamed = (connector: unknown): string =>
  connectionErrors.parse(
    "connection.invalid",
    connectorRequestSchema.shape.connector,
    connector
  );

/** One catalog entry an admin offers or hides, as it came over the wire. */
const offerSchema = z.discriminatedUnion("source", [
  // A native app. One hidden is a suite of this release, or an app the
  // catalog lists (`requireListed` in `setOffered`): one that signs in
  // with a login.
  z.strictObject({
    source: z.literal("native"),
    id: appProviderSchema,
    offered: z.boolean(),
  }),
  z.strictObject({
    source: z.literal("connector"),
    id: connectorIdSchema,
    offered: z.boolean(),
  }),
]);

/** A catalog entry's key, as the audit log names it. */
export const entryKey = (source: CatalogSource, id: string): string =>
  `${source}:${id}`;

/** The keys of the entries an admin hid. */
export const hiddenEntries = async (env: Env): Promise<Set<string>> => {
  const rows = await drizzle(env.DB)
    .select({
      source: hiddenConnectors.source,
      id: hiddenConnectors.connectorId,
    })
    .from(hiddenConnectors);
  // A row of a source the catalog no longer has hides no entry.
  return new Set(
    rows.flatMap(({ source, id }) => {
      const known = catalogSourceSchema.safeParse(source);
      return known.success ? [entryKey(known.data, id)] : [];
    })
  );
};

/**
 * Which catalog entries `role`'s catalog lists (`listedTo`): every one to
 * an admin, who chooses what is offered; to anyone else, those an admin
 * hasn't hidden. With the keys of those hidden (`hidden`), for an admin's
 * view of what is offered. The one rule for whatever names an entry to a
 * person: the catalog, an entry's tools, a workflow step's app.
 */
export const catalogListing = async (
  env: Env,
  role: string
): Promise<{
  hidden: ReadonlySet<string>;
  listedTo: (source: CatalogSource, id: string) => boolean;
}> => {
  const hidden = await hiddenEntries(env);
  return {
    hidden,
    listedTo: (source, id) =>
      isAdmin(role) || !hidden.has(entryKey(source, id)),
  };
};

/**
 * The catalog's entries, each with whether an admin hid it: what isn't
 * hidden is what can be connected here, as everyone but an admin sees the
 * catalog.
 */
export const catalogEntries = async (
  env: Env
): Promise<(CatalogEntry & { hidden: boolean })[]> => {
  const [catalog, hidden] = await Promise.all([
    env.CONNECT.catalog(),
    hiddenEntries(env),
  ]);
  return catalog.entries.map((entry) => ({
    ...entry,
    hidden: hidden.has(entryKey(entry.source, entry.id)),
  }));
};

/** Whether an admin hid the entry `source` `id`. */
const isHidden = async (
  env: Env,
  source: CatalogSource,
  id: string
): Promise<boolean> => {
  const hidden = await drizzle(env.DB)
    .select({ id: hiddenConnectors.connectorId })
    .from(hiddenConnectors)
    .where(
      and(
        eq(hiddenConnectors.source, source),
        eq(hiddenConnectors.connectorId, id)
      )
    )
    .get();
  return hidden !== undefined;
};

/**
 * The connections among `listed`, what connect lists for the person, with
 * one of `statuses`, of entries an admin hasn't hidden: `active` ones are
 * the `offeredConnections`; `needs_reauth` ones are those that can be
 * connected again, which a hidden entry's can't (above). For a caller
 * that needs that list itself too, so connect is asked once.
 */
export const offeredAmong = async (
  env: Env,
  listed: readonly ConnectionSummary[],
  statuses: readonly ("active" | "needs_reauth")[] = ["active"]
): Promise<ConnectionSummary[]> => {
  const hidden = await hiddenEntries(env);
  return listed.filter(
    (connection) =>
      connection.status !== "disconnected" &&
      statuses.includes(connection.status) &&
      !hidden.has(entryKey(connection.source, connection.provider))
  );
};

/**
 * The connections `person` may have their chat's agent ask for
 * (chat-connections.ts): their own personal ones and the shared ones, as
 * connect lists them, active, of entries an admin hasn't hidden. Hiding an
 * entry stops new requests for it and grants of those waiting, as it stops
 * new connections; what was granted before goes on, as above.
 */
export const offeredConnections = async (
  env: Env,
  person: ConnectionPerson
): Promise<ConnectionSummary[]> =>
  await offeredAmong(env, await env.CONNECT.listConnections(person));

/**
 * Refuses `connectionId` unless it is one of `person`'s
 * `offeredConnections`: what a chat's request for it needs to be granted.
 */
export const requireOfferedConnection = async (
  env: Env,
  person: ConnectionPerson,
  connectionId: string
): Promise<void> => {
  const offered = await offeredConnections(env, person);
  if (!offered.some(({ id }) => id === connectionId)) {
    throw permissionErrors.create("permission.invalid", {
      issues: [
        "object.connectionId: It is no longer connected, or no longer offered.",
      ],
    });
  }
};

/**
 * Refuses `id` unless connect's catalog lists it under `source`, as
 * `connection.invalid`: a connector's name is shaped as an app's, and
 * connect keeps records of apps no person starts here; a suite whose
 * connector the catalog doesn't list is started by no one either.
 */
const requireListed = async (
  env: Env,
  source: "native" | "connector",
  id: string
): Promise<void> => {
  try {
    await env.CONNECT.catalogTools({ source, id });
  } catch (error) {
    if (connectErrors.codeOf(error) === "connect.catalog_entry_not_found") {
      throw connectionErrors.create("connection.invalid");
    }
    throw error;
  }
};

/**
 * Refuses to start connecting the entry `source` `id`, as a `scope`
 * connection, while it is hidden, and records the refusal as connect
 * records its own (`provider`, `scope`, `outcome`, `reason`): someone went
 * around the catalog they were shown.
 */
const requireOffered = async (
  env: Env,
  person: ConnectionPerson,
  {
    source,
    id,
    scope,
  }: { source: CatalogSource; id: string; scope: ConnectionScope }
): Promise<void> => {
  if (!(await isHidden(env, source, id))) {
    return;
  }
  await keepAuditEvent(env, drizzle(env.DB), {
    actor: actorOf(person),
    action: "connection.connect",
    detail: {
      source,
      provider: id,
      scope,
      outcome: "refused",
      reason: "connection.not_offered",
    },
  });
  throw connectionErrors.create("connection.not_offered");
};

/**
 * A signed-in person's `connections`. Every call checks the session
 * first; connect checks the rest: who may connect
 * or disconnect what.
 */
export class ConnectionsRpc extends CoreRpcTarget implements ConnectionsApi {
  readonly #env: Env;
  readonly #check: SessionCheck;

  constructor(env: Env, check: SessionCheck) {
    super();
    this.#env = env;
    this.#check = check;
  }

  /** The person behind the session, checked now, as connect needs them. */
  async #person(): Promise<ConnectionPerson> {
    return await withPerson(
      this.#check,
      async (identity) => await personOf(this.#env, identity)
    );
  }

  async start(request: StartRequest): Promise<{ url: string }> {
    const person = await this.#person();
    const parsed = startRequestSchema.safeParse(request);
    if (!parsed.success) {
      throw connectionErrors.create("connection.invalid");
    }
    const { provider, scope, returnTo, client } = parsed.data;
    const suite = isSuiteProvider(provider);
    await requireListed(this.#env, suite ? "native" : "connector", provider);
    await requireOffered(this.#env, person, {
      source: suite ? "native" : "connector",
      id: provider,
      scope,
    });
    const config = signInConfig(this.#env);
    // A suite's sign-in is pinned to the organization's tenant there; a
    // connector's names none.
    const tenant =
      config === undefined || !suite ? undefined : tenantOf(config, provider);
    if (config === undefined || (suite && tenant === undefined)) {
      throw connectionErrors.create("connection.provider_unavailable");
    }
    const back = onOrigin(config.origin, returnTo);
    if (back === undefined) {
      throw connectionErrors.create("connection.invalid");
    }
    return await startOAuthConnection(this.#env, config, {
      person,
      provider,
      scope,
      ...(tenant === undefined ? {} : { tenant }),
      returnTo: `${back.pathname}${back.search}`,
      ...(client === undefined ? {} : { client }),
      // What a sign-in asked by class asks for (a suite's, or a connector's
      // that declares its rights); connect asks the rest for all they declare.
      ...(await consentAsked(this.#env)),
    });
  }

  async list(): Promise<ListedConnection[]> {
    const person = await this.#person();
    const listed = await this.#env.CONNECT.listConnections(person);
    const ids = [
      ...new Set(listed.flatMap(({ connectedBy }) => connectedBy ?? [])),
    ];
    const people =
      ids.length === 0
        ? []
        : await drizzle(this.#env.DB)
            .select({ id: users.id, name: users.name })
            .from(users)
            .where(inList(users.id, ids));
    const names = new Map(people.map(({ id, name }) => [id, name]));
    // A shared connection the Brain may hold reads of (shared-reads.ts):
    // its disconnect erases them, so the page says so, as for a person's
    // own (`mayHoldCapturesOf`). Said to admins alone, who disconnect and
    // erase it: a member outside its audience learns nothing of it.
    const holdingShared = isAdmin(person.role)
      ? await mayHoldReadsOf(
          this.#env,
          listed.flatMap(({ id, ownerUserId }) =>
            ownerUserId === null ? [id] : []
          )
        )
      : new Set<string>();
    return listed.map((connection) => ({
      ...connection,
      connectedByName:
        connection.connectedBy === null
          ? null
          : (names.get(connection.connectedBy) ?? null),
      ...(mayHoldCapturesOf(connection, person.userId) ||
      holdingShared.has(connection.id)
        ? { keepsReads: true as const }
        : {}),
    }));
  }

  async revocationsByHand(): Promise<RevocationToDo[]> {
    const person = await this.#person();
    const listed = await this.#env.CONNECT.revocationsByHand({ person });
    const ids = [
      ...new Set(listed.flatMap(({ ownerUserId }) => ownerUserId ?? [])),
    ];
    const people =
      ids.length === 0
        ? []
        : await drizzle(this.#env.DB)
            .select({ id: users.id, name: users.name })
            .from(users)
            .where(inList(users.id, ids));
    const names = new Map(people.map(({ id, name }) => [id, name]));
    // A removed member keeps their user row and name: only a membership
    // says they are still here. A guest's is no member's (roles.ts
    // `guestRole`); someone suspended is still one.
    const current =
      ids.length === 0
        ? []
        : await drizzle(this.#env.DB)
            .select({ userId: members.userId })
            .from(members)
            .where(
              and(inList(members.userId, ids), ne(members.role, guestRole))
            );
    const memberIds = new Set(current.map(({ userId }) => userId));
    // A personal connection's owner by name, as admins see members.
    return listed.map((each) => ({
      ...each,
      ownerName:
        each.ownerUserId === null
          ? null
          : (names.get(each.ownerUserId) ?? null),
      ownerIsMember:
        each.ownerUserId !== null && memberIds.has(each.ownerUserId),
    }));
  }

  /**
   * Connects with what the person typed: a connector whose server takes a
   * key, with the key; or a native app the catalog lists as signing in
   * with a login, with its fields. Core passes them on and keeps, logs and
   * audits nothing of them, nor says any of them in an error; connect
   * checks the rest (who may connect it for whom, which fields the login
   * takes, the key or the login with the app), and audits that a
   * connection was made, not with what.
   */
  async connectWithKey(
    request: ConnectWithKeyRequest
  ): Promise<{ url: string }> {
    const person = await this.#person();
    const parsed = connectWithKeyRequestSchema.safeParse(request);
    const config = signInConfig(this.#env);
    if (config === undefined) {
      throw connectionErrors.create("connection.provider_unavailable");
    }
    const back = parsed.success
      ? onOrigin(config.origin, parsed.data.returnTo)
      : undefined;
    if (!parsed.success || back === undefined) {
      throw connectionErrors.create("connection.invalid");
    }
    const { source, provider, scope, key, fields, hosts } = parsed.data;
    // What is typed goes only to an app the catalog lists that is no
    // suite, which signs in at its provider: a connector takes a key; a
    // native app a key or a login's fields, and its hosts, which connect
    // checks against it.
    if (
      (source === "connector" &&
        (fields !== undefined || hosts !== undefined)) ||
      (source === "native" && isSuiteProvider(provider))
    ) {
      throw connectionErrors.create("connection.invalid");
    }
    await requireListed(this.#env, source, provider);
    await requireOffered(this.#env, person, { source, id: provider, scope });
    // Only for a connection this person may make (their own, or an
    // admin's for the company): connect refuses and records the others
    // by role, as it does wherever they point.
    if (
      hosts !== undefined &&
      (scope === "personal" || isAdmin(person.role)) &&
      Object.values(hosts).some((host) =>
        isOwnHost(this.#env, config.origin, host)
      )
    ) {
      await keepAuditEvent(this.#env, drizzle(this.#env.DB), {
        actor: actorOf(person),
        action: "connection.connect",
        detail: {
          source,
          provider,
          scope,
          outcome: "refused",
          reason: "connection.host_invalid",
        },
      });
      throw connectionErrors.create("connection.host_invalid");
    }
    // The classes on for anyone: which of a new native connection's
    // reads it starts allowed (connect's tool-choices.ts), taken back for
    // a class that changed meanwhile.
    const before = await readToolClasses(this.#env);
    const classes = classesOnIn(before);
    const connected = await this.#env.CONNECT.connectWithKey({
      person,
      provider,
      scope,
      ...(fields === undefined ? { key } : { fields }),
      ...(hosts === undefined ? {} : { hosts }),
      classes,
    });
    await withdrawReadsChangedSince(this.#env, connected, before, classes);
    back.searchParams.set("connection", connected.connectionId);
    return { url: back.href };
  }

  /**
   * Adds a connector by its MCP server's URL, as the signed-in person,
   * with this deployment's origin from its config, where the server's
   * sign-in returns. Once the person is an admin, its source is generated
   * from the checked fields alone (`mcpConnectorSource`: its ID, made
   * here, the name typed as its title, the URL, how it gets a client and
   * whether its server sits inside the company's network) and built with
   * the compiler's `connector` target. Connect checks the person again,
   * and the rest (that the source is the one generated, the URL and where
   * it leads, the server's sign-in), keeps it as the connector's version
   * and audits it (GRA-1375, GRA-2325); what core refuses first, it audits
   * itself.
   * The client an admin entered goes beside the source, never in it.
   */
  async addConnector(request: unknown): Promise<{ id: string }> {
    const person = await this.#person();
    const refuse = async (refusal: CodedError): Promise<never> => {
      await keepAuditEvent(this.#env, drizzle(this.#env.DB), {
        actor: actorOf(person),
        action: "connector.added",
        detail: { outcome: "refused", reason: refusal.code },
      });
      throw refusal;
    };
    // Before anything is generated or built.
    if (!isAdmin(person.role)) {
      return await refuse(roleErrors.create("role.forbidden"));
    }
    const config = signInConfig(this.#env);
    if (config === undefined) {
      return await refuse(
        connectionErrors.create("connection.provider_unavailable")
      );
    }
    const parsed = addConnectorSchema.safeParse(request);
    if (!parsed.success) {
      return await refuse(connectionErrors.create("connection.invalid"));
    }
    const { auth } = parsed.data;
    const id = `mcp_${crypto.randomUUID().replaceAll("-", "")}`;
    const fields = urlConnectorFields(id, parsed.data);
    // What its manifest will hold, refused here as the manifest refuses it
    // (plain HTTP only inside the company's network, with a key in a
    // header there) rather than as a build that failed.
    if (!mcpManifestSchema.safeParse(fields.mcp).success) {
      return await refuse(connectionErrors.create("connection.invalid"));
    }
    const source = mcpConnectorSource(fields);
    let built: z.infer<typeof connectorBuildSchema> | undefined;
    try {
      built = connectorBuildSchema.safeParse(
        await platformRunner(this.#env, `connector:${person.userId}`).run(
          "bundler",
          "connector",
          [{ [mcpConnectorEntry]: source }, mcpConnectorEntry]
        )
      ).data;
    } catch (error) {
      // The sandbox stopped it or had no room: nothing was added.
      if (
        !(error instanceof PlatformBoundError) &&
        !(error instanceof SandboxUnavailableError)
      ) {
        throw error;
      }
      log.error("connectors.build_failed", errorFields(error));
    }
    if (built?.ok !== true) {
      if (built !== undefined) {
        log.error("connectors.build_failed", {
          refusals: built.refusals.join("\n"),
        });
      }
      return await refuse(
        connectionErrors.create("connection.provider_unavailable")
      );
    }
    return await this.#env.CONNECT.addConnector({
      person,
      origin: config.origin,
      id,
      source,
      code: built.code,
      compiler: compilerVersion,
      ...(auth.kind === "oauth" && auth.client !== undefined
        ? { client: auth.client }
        : {}),
    });
  }

  /**
   * How many accounts are connected through a connector, anyone's, as the
   * signed-in person: connect checks the role.
   */
  async connectorAccounts(connector: unknown): Promise<number> {
    const person = await this.#person();
    return await this.#env.CONNECT.connectorAccounts({
      person,
      connector: connectorNamed(connector),
    });
  }

  /**
   * Removes a connector made from a URL, with every account connected
   * through it, as the signed-in person: connect checks the role and the
   * kind, disconnects each account and audits it
   * (connect's src/connector-removal.ts). What core keeps by the connector
   * or its connections follows from connect's record of it
   * (audit-drains.ts), but that its shared connections' records in the
   * Brain are closed before this answers, as at a disconnect
   * (`closeOnDisconnect`): every one connect names, also for a connector it
   * removed already, so asking again closes what failed to close here.
   */
  async removeConnector(connector: unknown): Promise<void> {
    const person = await this.#person();
    const { shared } = await this.#env.CONNECT.removeConnector({
      person,
      connector: connectorNamed(connector),
    });
    await Promise.all(
      shared.map(async (connectionId) => {
        await closeOnDisconnect(this.#env, connectionId, {
          type: "person",
          userId: person.userId,
        });
      })
    );
  }

  /**
   * Suggests a connector made from a URL to Grasp's catalog, or withdraws
   * that, as the signed-in person (GRA-2641): the role first, then that
   * Grasp's admin can read this deployment at all, both refused and
   * audited here; connect checks the role again, then the connector, and
   * audits what changed (connect's src/connector-suggestions.ts).
   */
  async setSuggested(
    connector: unknown,
    suggested: unknown
  ): Promise<SuggestionState> {
    const person = await this.#person();
    const action =
      suggested === false
        ? "connector.suggestion_withdrawn"
        : "connector.suggested";
    const refuse = async (refusal: CodedError): Promise<never> => {
      await keepAuditEvent(this.#env, drizzle(this.#env.DB), {
        actor: actorOf(person),
        action,
        detail: { outcome: "refused", reason: refusal.code },
      });
      throw refusal;
    };
    if (!isAdmin(person.role)) {
      return await refuse(roleErrors.create("role.forbidden"));
    }
    if (!adminReaches(this.#env)) {
      return await refuse(
        connectionErrors.create("connection.suggestions_unavailable")
      );
    }
    const parsed = connectorSuggestionSchema
      .omit({ person: true })
      .safeParse({ connector, suggested });
    if (!parsed.success) {
      return await refuse(connectionErrors.create("connection.invalid"));
    }
    return await this.#env.CONNECT.setConnectorSuggested({
      person,
      ...parsed.data,
    });
  }

  /**
   * What adding the MCP server at `url` needs, asked by the signed-in
   * person before they add it: connect checks the role again, then the
   * address as adding it does, keeps nothing and audits it; what core
   * refuses first, it audits itself.
   */
  async checkServer(url: unknown): Promise<ServerCheck> {
    const person = await this.#person();
    const parsed = publicServerUrlSchema.safeParse(url);
    const host = parsed.success ? new URL(parsed.data).host : undefined;
    if (!isAdmin(person.role)) {
      return await this.#refuseServer(
        person,
        "connector.checked",
        host,
        roleErrors.create("role.forbidden")
      );
    }
    if (!parsed.success) {
      return await this.#refuseServer(
        person,
        "connector.checked",
        host,
        connectionErrors.create("connection.invalid")
      );
    }
    return await this.#env.CONNECT.checkServer({ person, url: parsed.data });
  }

  /**
   * The MCP server of the app whose website is `website`, looked for by the
   * signed-in person (connect's src/server-lookup.ts): connect checks the
   * role again, looks, keeps nothing and audits it; what core refuses
   * first, it audits itself, with nothing typed that may be a secret
   * (`recordedHostOf`).
   */
  async findServer(website: unknown): Promise<ServerSearch> {
    const person = await this.#person();
    const parsed = websiteSchema.safeParse(website);
    if (!isAdmin(person.role)) {
      let host: string | undefined;
      if (parsed.success) {
        // The Public Suffix List, loaded for this alone.
        const { recordedHostOf } = await import("@grasp-os/shared/website");
        host = recordedHostOf(parsed.data);
      }
      return await this.#refuseServer(
        person,
        "connector.looked_up",
        host,
        roleErrors.create("role.forbidden")
      );
    }
    if (!parsed.success) {
      return await this.#refuseServer(
        person,
        "connector.looked_up",
        undefined,
        connectionErrors.create("connection.website_refused")
      );
    }
    return await this.#env.CONNECT.findServer({
      person,
      website: parsed.data,
    });
  }

  /** Refuses `person` asking about a server, at `host` if they named one, and audits it. */
  async #refuseServer(
    person: ConnectionPerson,
    action: "connector.checked" | "connector.looked_up",
    host: string | undefined,
    refusal: CodedError
  ): Promise<never> {
    await keepAuditEvent(this.#env, drizzle(this.#env.DB), {
      actor: actorOf(person),
      action,
      detail: {
        ...(host !== undefined && { host }),
        outcome: "refused",
        reason: refusal.code,
      },
    });
    throw refusal;
  }

  /**
   * A connector's tools for an admin, with their classes and the names
   * blocked, as the signed-in person: connect checks the role.
   */
  async connectorTools(
    connector: unknown,
    load?: unknown
  ): Promise<ConnectorTools> {
    const person = await this.#person();
    const parsed = connectorToolsRequestSchema
      .omit({ person: true })
      .safeParse({ connector, load });
    if (!parsed.success) {
      throw connectionErrors.create("connection.invalid");
    }
    return await this.#env.CONNECT.connectorTools({ ...parsed.data, person });
  }

  /**
   * Blocks some of a connector's tools by their names, or lets them
   * through again, all at once, as the signed-in person: connect checks
   * the role, and audits it once.
   */
  async blockConnectorTools(request: unknown): Promise<void> {
    const person = await this.#person();
    const parsed = blockConnectorToolsSchema
      .omit({ person: true })
      .safeParse(request);
    if (!parsed.success) {
      throw connectionErrors.create("connection.invalid");
    }
    await this.#env.CONNECT.blockConnectorTools({ ...parsed.data, person });
  }

  /**
   * Each tool of a connection to a connector or a native suite with what
   * it may do in chats (GRA-2383), as the signed-in person: connect
   * answers its admin for a shared one, its owner for a personal one.
   */
  async connectionToolChoices(
    connectionId: unknown,
    load?: unknown
  ): Promise<ConnectionToolChoices> {
    const person = await this.#person();
    const parsed = connectionToolChoicesRequestSchema
      .omit({ person: true })
      .safeParse({ connectionId, load });
    if (!parsed.success) {
      throw connectionErrors.create("connection.invalid");
    }
    const choices = await this.#env.CONNECT.connectionToolChoices({
      ...parsed.data,
      person,
    });
    return {
      ...choices,
      tools: await withClassesOff(
        this.#env,
        parsed.data.connectionId,
        choices.tools
      ),
    };
  }

  /**
   * Sets what some tools of a connection may do in chats, all or none, as
   * the signed-in person (`setToolChoicesAs`).
   */
  async setToolChoices(request: unknown): Promise<void> {
    const person = await this.#person();
    await setToolChoicesAs(this.#env, person, request);
  }

  /**
   * Allows as Read every read-only tool of a connection nobody chose for
   * yet, as the signed-in person: connect checks who may, and audits it.
   * A suite's tool whose class is off for everyone stays unchosen: Grasp
   * asks the suite for none of its rights (`setToolChoicesAs`).
   */
  async allowReadTools(connectionId: unknown): Promise<{ allowed: number }> {
    const person = await this.#person();
    return await allowReadToolsAs(this.#env, person, connectionId);
  }

  /**
   * A suite's tools for an admin, with their classes and the names
   * blocked, as the signed-in person: connect checks the role.
   */
  async suiteTools(provider: unknown): Promise<ConnectorTools> {
    const person = await this.#person();
    const parsed = suiteToolsRequestSchema
      .omit({ person: true })
      .safeParse({ provider });
    if (!parsed.success) {
      throw connectionErrors.create("connection.invalid");
    }
    return await this.#env.CONNECT.suiteTools({ ...parsed.data, person });
  }

  /**
   * Blocks some of a suite's tools by their names, or lets them through
   * again, all at once, as the signed-in person: connect checks the role
   * and staff, and audits it once.
   */
  async blockSuiteTools(request: unknown): Promise<void> {
    const person = await this.#person();
    const parsed = blockSuiteToolsSchema
      .omit({ person: true })
      .safeParse(request);
    if (!parsed.success) {
      throw connectionErrors.create("connection.invalid");
    }
    await this.#env.CONNECT.blockSuiteTools({ ...parsed.data, person });
  }

  async disconnect(connectionId: string): Promise<{ revoked: boolean }> {
    const person = await this.#person();
    // Whose it is, read before connect stops it (it keeps its owner).
    const [owner] = await connectionOwnersOf(this.#env, [connectionId]);
    // A revocation never waits on the Brain: connect stops it first, and
    // what the Brain kept through it goes in the background
    // (`eraseCapturesSoon`), so a slow store never holds the answer up.
    const disconnected = await this.#env.CONNECT.disconnect({
      person,
      connectionId,
    });
    waitUntil(eraseCapturesSoon(this.#env, person, connectionId));
    // A shared connection's records in the Brain: closed before this
    // answers, so nobody reads them from then on and no audience is
    // opened on it again; connect's record of the disconnect erases them
    // (shared-reads.ts, capture-erasures.ts). A close that fails fails
    // the disconnect, so it is never answered as done while its records
    // can still be read: disconnecting again is safe, as connect answers
    // an already stopped connection as not revoked, and the close runs
    // again.
    if (owner?.id === connectionId && owner.ownerUserId === null) {
      await closeOnDisconnect(this.#env, connectionId, {
        type: "person",
        userId: person.userId,
      });
    } else if (owner?.id === connectionId && owner.status !== "disconnected") {
      // Clear idle pages now. Connect's outbox covers an interrupted
      // request, a failed write and disconnects made elsewhere.
      waitUntil(recheckPersonalDisconnect(this.#env, connectionId));
    }
    // Their own connection, captures and sync alike: closed in core's
    // database before this answers, also when it was already stopped, so
    // no forget or choice about one of its captures, and no sync, writes
    // anything from then on, whenever connect's record of it is drained
    // (brain/sync.ts `fenceDisconnect`). Last, so a close that fails
    // holds back none of the work above; it fails the disconnect, and
    // disconnecting again closes it.
    if (owner?.id === connectionId && mayHoldCapturesOf(owner, person.userId)) {
      await fenceDisconnect(this.#env, connectionId);
    }
    return disconnected;
  }

  // Anyone signed in may see what can be connected; connect checks the
  // request itself.

  async catalog(): Promise<OfferedCatalog> {
    return await withPerson(this.#check, async ({ role }) => {
      // Whether a connector is suggested to Grasp's catalog, and the
      // address that sends, are an admin's to read, and only where Grasp's
      // admin reads this deployment: asked of connect only then, which
      // otherwise sends neither.
      const suggestions = isAdmin(role) && adminReaches(this.#env);
      const [catalog, { hidden, listedTo }] = await Promise.all([
        this.#env.CONNECT.catalog(suggestions ? { suggestions } : undefined),
        catalogListing(this.#env, role),
      ]);
      return {
        ...catalog,
        // Admins choose what is offered, so they see what isn't.
        entries: catalog.entries
          .filter(({ source, id }) => listedTo(source, id))
          .map((entry) => ({
            ...entry,
            offered: !hidden.has(entryKey(entry.source, entry.id)),
          })),
      };
    });
  }

  async setOffered(
    source: CatalogSource,
    id: string,
    offered: boolean
  ): Promise<void> {
    await withPerson(this.#check, async (identity) => {
      requireAdmin(identity);
      const parsed = offerSchema.safeParse({ source, id, offered });
      if (!parsed.success) {
        throw connectionErrors.create("connection.invalid");
      }
      const entry = parsed.data;
      // Hidden only while the catalog lists it: a suite
      // without asking connect, so an admin can hide one while connect
      // can't load its connector. Offered again whatever the catalog
      // says, so an app it stopped listing isn't hidden for ever.
      if (
        entry.source === "native" &&
        !entry.offered &&
        !isSuiteProvider(entry.id)
      ) {
        await requireListed(this.#env, "native", entry.id);
      }
      const db = drizzle(this.#env.DB);
      // Recorded only when it changed something: offering what is offered
      // already, or hiding what is hidden, leaves no event.
      const event = outboxedIfChanged(db, {
        actor: actorOf(identity),
        action: "connection.offer_changed",
        target: {
          type: "catalog_entry",
          id: entryKey(entry.source, entry.id),
        },
        detail: {
          source: entry.source,
          provider: entry.id,
          offered: entry.offered,
        },
      });
      const thisEntry = and(
        eq(hiddenConnectors.source, entry.source),
        eq(hiddenConnectors.connectorId, entry.id)
      );
      await (entry.offered
        ? auditedBatch(this.#env, db, [
            db.delete(hiddenConnectors).where(thisEntry),
            event,
          ])
        : auditedBatch(this.#env, db, [
            db
              .insert(hiddenConnectors)
              .values({
                source: entry.source,
                connectorId: entry.id,
                hiddenBy: identity.userId,
                hiddenAt: new Date(),
              })
              .onConflictDoNothing(),
            event,
          ]));
    });
  }

  async toolClasses(): Promise<ToolClassSetting[]> {
    return await withPerson(this.#check, async (identity) => {
      requireAdmin(identity);
      return await readToolClasses(this.#env);
    });
  }

  async setToolClass(toolClass: unknown, audience: unknown): Promise<void> {
    await withPerson(this.#check, async (identity) => {
      await setToolClass(this.#env, identity, toolClass, audience);
    });
  }

  async sharedMailboxes(): Promise<SharedMailboxSetting[]> {
    return await withPerson(this.#check, async (identity) => {
      requireAdmin(identity);
      return await readSharedMailboxes(this.#env);
    });
  }

  async pointSharedMailbox(mailbox: unknown, audience: unknown): Promise<void> {
    await withPerson(this.#check, async (identity) => {
      await pointSharedMailbox(this.#env, identity, mailbox, audience);
    });
  }

  async audiences(): Promise<ConnectionAudienceSetting[]> {
    return await withPerson(
      this.#check,
      async (identity) => await readConnectionAudiences(this.#env, identity)
    );
  }

  async setAudience(
    connectionId: unknown,
    audience: unknown,
    from: unknown,
    acknowledged?: unknown
  ): Promise<void> {
    await withPerson(this.#check, async (identity) => {
      await setConnectionAudience(
        this.#env,
        identity,
        connectionId,
        audience,
        from,
        acknowledged
      );
    });
  }

  async eraseBrainReads(connectionId: unknown): Promise<void> {
    await withPerson(this.#check, async (identity) => {
      await eraseBrainReads(this.#env, identity, connectionId);
    });
  }

  async syncPlaces(connectionId: unknown): Promise<SharedSyncPlaces | null> {
    return await withPerson(
      this.#check,
      async (identity) =>
        await readSyncPlaces(
          this.#env,
          identity,
          async () => await personOf(this.#env, identity),
          connectionId
        )
    );
  }

  async installedAccounts(
    connectionId: unknown
  ): Promise<InstalledAccounts | null> {
    const person = await this.#person();
    const id = connectionIdSchema.safeParse(connectionId);
    if (!id.success) {
      throw connectionErrors.create("connection.invalid");
    }
    return await this.#env.CONNECT.installedAccounts({
      person,
      connectionId: id.data,
    });
  }

  async startInstall(request: unknown): Promise<{ url: string }> {
    const person = await this.#person();
    const parsed = startInstallRequestSchema.safeParse(request);
    if (!parsed.success) {
      throw connectionErrors.create("connection.invalid");
    }
    const config = signInConfig(this.#env);
    const callbackOrigin = config?.callbackOrigin;
    // The vendor sends the browser back to the app's setup address, the
    // relay: a deployment without one has no way back.
    if (config === undefined || callbackOrigin === undefined) {
      throw connectionErrors.create("connection.provider_unavailable");
    }
    const back = onOrigin(config.origin, parsed.data.returnTo);
    if (back === undefined) {
      throw connectionErrors.create("connection.invalid");
    }
    const { url } = await this.#env.CONNECT.startInstall({
      person,
      connectionId: parsed.data.connectionId,
      origin: config.origin,
      callbackOrigin,
      returnTo: `${back.pathname}${back.search}`,
    });
    return {
      url: await relayedAuthorizationUrl(
        this.#env,
        config.origin,
        callbackOrigin,
        url
      ),
    };
  }

  async pickSyncPlaces(request: unknown): Promise<void> {
    await withPerson(this.#check, async (identity) => {
      await pickSyncPlaces(
        this.#env,
        identity,
        async () => await personOf(this.#env, identity),
        request
      );
    });
  }

  async stephenReach(): Promise<StephenReach> {
    return await withPerson(this.#check, async (identity) => {
      requireAdmin(identity);
      return await readStephenReach(this.#env);
    });
  }

  async setStephenReach(on: unknown, audience: unknown): Promise<void> {
    await withPerson(this.#check, async (identity) => {
      await setStephenReach(this.#env, identity, on, audience);
    });
  }

  async setStephenPlace(
    place: unknown,
    audience: unknown,
    acts: unknown
  ): Promise<void> {
    await withPerson(this.#check, async (identity) => {
      await setStephenPlace(this.#env, identity, place, audience, acts);
    });
  }

  async agents(): Promise<AgentDetails[]> {
    return await withPerson(
      this.#check,
      async (identity) => await listAgentDetails(this.#env, identity)
    );
  }

  async agent(agentId: unknown): Promise<AgentDetails> {
    return await withPerson(
      this.#check,
      async (identity) => await readAgentDetails(this.#env, identity, agentId)
    );
  }

  async ownAgents(): Promise<Agent[]> {
    return await withPerson(
      this.#check,
      async (identity) => await listOwnAgents(this.#env, identity.userId)
    );
  }

  async makeOwnAgent(input: unknown): Promise<Agent> {
    return await withPerson(
      this.#check,
      async (identity) => await makeOwnAgent(this.#env, identity, input)
    );
  }

  async offerOwnAgent(agentId: unknown, offered: unknown): Promise<void> {
    await withPerson(this.#check, async (identity) => {
      await offerOwnAgent(this.#env, identity, agentId, offered);
    });
  }

  async offeredAgents(): Promise<Agent[]> {
    return await withPerson(
      this.#check,
      async (identity) => await listOfferedAgents(this.#env, identity)
    );
  }

  async adoptAgent(agentId: unknown): Promise<void> {
    await withPerson(this.#check, async (identity) => {
      await adoptAgent(this.#env, identity, agentId);
    });
  }

  async declineAgent(agentId: unknown): Promise<void> {
    await withPerson(this.#check, async (identity) => {
      await declineAgent(this.#env, identity, agentId);
    });
  }

  async ownAgentsUsage(): Promise<OwnAgentsUsage[]> {
    return await withPerson(this.#check, async (identity) => {
      requireAdmin(identity);
      return await ownAgentsUsage(this.#env, spendMonth(this.#env));
    });
  }

  async agentApps(agentId: unknown): Promise<AgentApp[]> {
    return await withPerson(
      this.#check,
      async (identity) => await listAgentApps(this.#env, identity, agentId)
    );
  }

  async setAgentApp(
    agentId: unknown,
    app: unknown,
    on: unknown
  ): Promise<void> {
    await withPerson(this.#check, async (identity) => {
      await setAgentApp(this.#env, identity, agentId, app, on);
    });
  }

  async makeAgent(input: unknown): Promise<Agent> {
    return await withPerson(
      this.#check,
      async (identity) => await makeAgent(this.#env, identity, input)
    );
  }

  async changeAgent(agentId: unknown, input: unknown): Promise<void> {
    await withPerson(this.#check, async (identity) => {
      await changeAgent(this.#env, identity, agentId, input);
    });
  }

  async setAgentPaused(agentId: unknown, paused: unknown): Promise<void> {
    await withPerson(this.#check, async (identity) => {
      await setAgentPaused(this.#env, identity, agentId, paused);
    });
  }

  async deleteAgent(agentId: unknown): Promise<void> {
    await withPerson(this.#check, async (identity) => {
      await deleteAgent(this.#env, identity, agentId);
    });
  }

  async agentDocuments(agentId: unknown): Promise<AgentDocument[]> {
    return await withPerson(
      this.#check,
      async (identity) => await listAgentDocuments(this.#env, identity, agentId)
    );
  }

  async addAgentDocument(
    agentId: unknown,
    file: unknown
  ): Promise<AgentDocument> {
    return await withPerson(
      this.#check,
      async (identity) =>
        await addAgentDocument(this.#env, identity, agentId, file)
    );
  }

  async removeAgentDocument(
    agentId: unknown,
    documentId: unknown
  ): Promise<void> {
    await withPerson(this.#check, async (identity) => {
      await removeAgentDocument(this.#env, identity, agentId, documentId);
    });
  }

  async makeAgentWake(agentId: unknown, input: unknown): Promise<AgentWake> {
    return await withPerson(
      this.#check,
      async (identity) =>
        await makeAgentWake(this.#env, identity, agentId, input)
    );
  }

  async setAgentWakePaused(wakeId: unknown, paused: unknown): Promise<void> {
    await withPerson(this.#check, async (identity) => {
      await setAgentWakePaused(this.#env, identity, wakeId, paused);
    });
  }

  async deleteAgentWake(wakeId: unknown): Promise<void> {
    await withPerson(this.#check, async (identity) => {
      await deleteAgentWake(this.#env, identity, wakeId);
    });
  }

  async setAgentReach(
    agentId: unknown,
    on: unknown,
    audience: unknown
  ): Promise<void> {
    await withPerson(this.#check, async (identity) => {
      await setAgentReach(this.#env, identity, agentId, on, audience);
    });
  }

  async setAgentToolClass(
    agentId: unknown,
    toolClass: unknown,
    audience: unknown
  ): Promise<void> {
    await withPerson(this.#check, async (identity) => {
      await setAgentToolClass(
        this.#env,
        identity,
        agentId,
        toolClass,
        audience
      );
    });
  }

  async requestApp(request: AppRequestInput): Promise<AppRequest> {
    return await withPerson(
      this.#check,
      async (identity) => await requestApp(this.#env, identity, request)
    );
  }

  async appRequests(): Promise<AppRequest[]> {
    return await withPerson(
      this.#check,
      async () => await listAppRequests(this.#env)
    );
  }

  async catalogTools(
    source: CatalogSource,
    id: string
  ): Promise<CatalogTool[]> {
    const { role } = await this.#check();
    // A hidden entry isn't in anyone's catalog but an admin's, so to
    // everyone else it has no tools either: as for an entry there isn't.
    const entry = catalogSourceSchema.safeParse(source);
    const { listedTo } = await catalogListing(this.#env, role);
    if (entry.success && typeof id === "string" && !listedTo(entry.data, id)) {
      throw connectErrors.create("connect.catalog_entry_not_found");
    }
    return await this.#env.CONNECT.catalogTools({
      source,
      id,
    });
  }
}

/** Why a flow didn't finish, as the page the browser returns to reads it. */
const errorCodeOf = (error: unknown): string => {
  const code =
    connectionErrors.codeOf(error) ??
    connectErrors.codeOf(error) ??
    roleErrors.codeOf(error);
  if (code === undefined) {
    log.error("connection.finish_failed", errorFields(error));
  }
  return code ?? "internal.unexpected";
};

/**
 * The pages besides the Integrations page that read `connectionError` and
 * say why a flow didn't finish: a flow that fails and started on one of
 * them goes back there.
 */
const saysWhy: ReadonlySet<string> = new Set(["/setup"]);

/**
 * Sends the browser on, never caching the answer, and never passing the
 * callback's URL (it carries the code) on as a referrer.
 */
const redirect = (to: URL): Response =>
  new Response(null, {
    status: 303,
    headers: {
      location: to.href,
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
    },
  });

/**
 * The deployment's client metadata document (MCP 2026-07-28), where an
 * MCP server's authorization server reads who connect is when connect
 * signs in there without registering (connect's mcp-discovery.ts): a
 * public client that returns to this origin's callback alone. Public, as
 * the specification has it: it names no secret.
 */
export const clientMetadataResponse = (
  request: Request,
  env: Env
): Response | undefined => {
  const config = signInConfig(env);
  if (request.method !== "GET" || config === undefined) {
    return undefined;
  }
  return Response.json({
    client_id: new URL(connectorClientMetadataPath, config.origin).href,
    client_name: "Grasp",
    redirect_uris: [new URL(connectionCallbackPath, config.origin).href],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  });
};

/**
 * Whether the connection a consent just stored waits to be connected
 * again for what was turned on since core read `asked`: a class an admin
 * turned on, or a shared mailbox pointed at, while connect checked the
 * grant and stored the connection. Turning it on asks the same of the
 * connections connect holds by then (tool-classes.ts, shared-mailboxes.ts),
 * which may be before this one was stored: read again after it was, one
 * of the two finds it, and it is then read back. Neither Worker reads D1
 * through a session or a replica, so the read after the store sees it.
 */
const askedAgainSince = async (
  env: Env,
  person: ConnectionPerson,
  connectionId: string,
  asked: ConsentAsked
): Promise<boolean> => {
  const now = await consentAsked(env);
  const mailboxSince = now.sharedMailbox && !asked.sharedMailbox;
  // A shared mailbox's rights to send from it come with Reach others.
  const since = now.classes.filter(
    (each) =>
      !asked.classes.includes(each) || (mailboxSince && each === "reach-others")
  );
  if (since.length === 0 && !mailboxSince) {
    return false;
  }
  await env.CONNECT.requireClassRights({
    classes: since,
    sharedMailbox: now.sharedMailbox,
  });
  const listed = await env.CONNECT.listConnections(person);
  return listed.some(
    ({ id, status }) => id === connectionId && status === "needs_reauth"
  );
};

/**
 * What a failed flow's redirect names for support, as its query has it:
 * the release this deployment runs (core's `PLATFORM_CHANGE`), as its
 * fixed form has it, never secret.
 */
const supportParams = (env: Env): [string, string][] => {
  const release = releaseNameSchema.safeParse(
    deploymentConfig(
      platformChangeSchema,
      "PLATFORM_CHANGE",
      env.PLATFORM_CHANGE
    )?.release
  );
  return release.success ? [["connectionRelease", release.data]] : [];
};

/**
 * Where a flow that `finished` goes on to, rather than back: the page where
 * Grasp's app, which signed in, is installed, where connect counts no
 * installation of it the person can reach, with its state put through the
 * relay, so the person comes back through it as they came. None without a
 * relay that signs it, which the vendor's setup address is.
 */
const installPageOf = async (
  env: Env,
  config: SignInConfig,
  finished: FlowFinished
): Promise<URL | undefined> => {
  const { callbackOrigin } = config;
  if (finished.install === undefined || callbackOrigin === undefined) {
    return undefined;
  }
  try {
    return new URL(
      await relayedAuthorizationUrl(
        env,
        config.origin,
        callbackOrigin,
        finished.install
      )
    );
  } catch {
    // Connected all the same: back as any flow goes, uninstalled.
    return undefined;
  }
};

/**
 * The provider's redirect back, on the client's origin. The session cookie
 * comes along (a top-level navigation sends `SameSite=Lax` cookies), and
 * connect finishes the flow only for the person who started it, so a
 * callback URL opened by anyone else (sent by an attacker, say) attaches
 * nothing to anyone. Core forwards the code without logging it: the request
 * log has the path only.
 */
export const handleConnectionCallback = async (
  request: Request,
  env: Env,
  onConnected?: (userId: string) => void
): Promise<Response | undefined> => {
  const config = signInConfig(env);
  if (request.method !== "GET" || config === undefined) {
    return undefined;
  }
  // A flow that fails returns to the Integrations page, where people start
  // connecting and can read why; one started on a page that says why too
  // (`saysWhy`: the setup, so an onboarding step stays the onboarding)
  // returns there. Only a live flow of the same person's says where it
  // started, and only a path on this origin is followed (`onOrigin`).
  const integrationsPage = new URL("/connectors", config.origin);
  let startedFrom: string | undefined;
  // What it names for support (`supportParams`) only once the person
  // signed in is known: anyone may open this URL, and the release a
  // deployment runs is not for anyone.
  const failed = (code: string, signedIn = false): Response => {
    const started =
      startedFrom === undefined
        ? undefined
        : onOrigin(config.origin, startedFrom);
    const back =
      started !== undefined && saysWhy.has(started.pathname)
        ? started
        : integrationsPage;
    back.searchParams.delete("connection");
    back.searchParams.set("connectionError", code);
    const support = signedIn ? supportParams(env) : [];
    for (const [name, value] of support) {
      back.searchParams.set(name, value);
    }
    return redirect(back);
  };
  const params = new URL(request.url).searchParams;
  const state = params.get("state");
  if (state === null || state === "") {
    return failed("connection.flow_invalid");
  }
  // A staff member's ask is in the client's audit log, refused or
  // not (staff-audit.ts).
  const identity = await routeMember(
    env,
    await identify(env, request.headers),
    "connections.callback"
  );
  if (identity === undefined) {
    // Spent, so the code in this URL can't be brought back to finish it.
    await env.CONNECT.abandonFlow(state);
    return failed(authErrors.create("auth.unauthenticated").code);
  }
  // Back from installing Grasp's app at the vendor, after signing in with
  // it: connected already, and back to where they started, saying where
  // the vendor still counts no installation that an owner there has to
  // approve it. Nothing but the state is read of what came back.
  if (isInstallState(state)) {
    let returned: InstallReturn;
    try {
      const person = await personOf(env, identity);
      startedFrom = await env.CONNECT.flowReturn({ person, state });
      returned = await env.CONNECT.finishInstall({ person, state });
    } catch (error) {
      return failed(errorCodeOf(error), true);
    }
    const back = onOrigin(config.origin, returned.returnTo) ?? integrationsPage;
    back.searchParams.set("connection", returned.connectionId);
    if (returned.installed === false) {
      back.searchParams.set("approval", "pending");
    }
    return redirect(back);
  }
  let finished: FlowFinished;
  let askedAgain: boolean;
  try {
    const person = await personOf(env, identity);
    // What a suite's grant must hold to be kept: the classes on now, as
    // the consent comes back, not as it started. From the settings they
    // are compared with once it is stored.
    const [before, sharedMailbox] = await Promise.all([
      readToolClasses(env),
      anyMailboxPointed(env),
    ]);
    const asked = { classes: classesOnIn(before), sharedMailbox };
    // Read before finishing, which spends the flow: where to go back to if it fails.
    startedFrom = await env.CONNECT.flowReturn({ person, state });
    finished = await env.CONNECT.finishConnection({
      person,
      state,
      code: params.get("code") ?? undefined,
      // Only whether there is one matters; the provider's text isn't kept.
      error: params.get("error")?.slice(0, 64) ?? undefined,
      // Which authorization server answered (RFC 9207), for connect to
      // check against the one the sign-in started at.
      iss: params.get("iss") ?? undefined,
      ...asked,
    });
    await withdrawReadsChangedSince(env, finished, before, asked.classes);
    askedAgain = await askedAgainSince(
      env,
      person,
      finished.connectionId,
      asked
    );
    // The accounts it proves are theirs, for the reader lists the Brain
    // copies (GRA-1761): failed, the flow fails, and connecting again in
    // place claims them.
    const connectedAccounts = await env.CONNECT.personalAccounts(
      identity.userId
    );
    await claimConnectedTokens(env, identity.userId, connectedAccounts);
    const { connectionId } = finished;
    if (
      connectedAccounts.some(
        (account) => account.connected && account.connectionId === connectionId
      )
    ) {
      await rememberPersonalAccount(env, identity.userId, connectionId);
    }
  } catch (error) {
    return failed(errorCodeOf(error), true);
  }
  // Stored, then asked again for what was turned on since: what the
  // person must do now is give the consent again.
  if (askedAgain) {
    return failed("connection.consent_partial");
  }
  // A chat app may be waiting on it (channels/connect-own.ts).
  onConnected?.(identity.userId);
  const installing = await installPageOf(env, config, finished);
  if (installing !== undefined) {
    return redirect(installing);
  }
  const back = onOrigin(config.origin, finished.returnTo) ?? integrationsPage;
  back.searchParams.set("connection", finished.connectionId);
  return redirect(back);
};

/** A logo's address: `catalogLogoUrl`'s path, with the entry it names. */
const catalogLogoPattern = new RegExp(
  `^${catalogLogoPath}/connector/(?<id>[^/]+)$`,
  "u"
);

/** Whether `pathname` is a catalog entry's logo's. */
export const isCatalogLogoPath = (pathname: string): boolean =>
  pathname.startsWith(`${catalogLogoPath}/`);

/**
 * A catalog entry's logo, from the deployment's own origin, for anyone
 * signed in whose catalog lists the entry (`catalogListing`, the one rule
 * for whatever names an entry to a person): connect fetched it from the
 * entry's provider and checked that it is an image of the type it is sent
 * as (connect's logos.ts). An entry an admin hid is, to everyone else, as
 * one there isn't: 404, and connect is not asked, so no one learns of a
 * hidden connector, or makes connect look its logo up, by its ID. Every
 * answer on this path runs no script, even an SVG opened on its own, and
 * is read by this origin's pages alone (`setSecurityHeaders`).
 */
export const catalogLogoResponse = async (
  request: Request,
  env: Env,
  pathname: string,
  requestId: string
): Promise<Response> => {
  const notFound = () =>
    errorResponse(404, requestErrors.create("request.not_found"), requestId);
  const named = catalogLogoPattern.exec(pathname)?.groups;
  const logoRequest = catalogLogoRequestSchema.safeParse(named);
  if (request.method !== "GET" || !logoRequest.success) {
    return notFound();
  }
  // A staff member's ask is in the client's audit log, refused or
  // not (staff-audit.ts).
  const person = await routeMember(
    env,
    await identify(env, request.headers),
    "connections.catalog_logo"
  );
  if (person === undefined) {
    return errorResponse(
      401,
      authErrors.create("auth.unauthenticated"),
      requestId
    );
  }
  const { listedTo } = await catalogListing(env, person.role);
  if (!listedTo("connector", logoRequest.data.id)) {
    return notFound();
  }
  const logo = await env.CONNECT.catalogLogo(logoRequest.data);
  if (logo === null) {
    return notFound();
  }
  return new Response(logo.bytes, {
    headers: {
      "content-type": logo.contentType,
      "content-length": String(logo.bytes.byteLength),
    },
  });
};
