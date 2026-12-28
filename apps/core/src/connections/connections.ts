import { compilerVersion } from "@grasp-os/compiler";
import {
  mcpConnectorEntry,
  mcpConnectorSource,
  urlConnectorFields,
} from "@grasp-os/compiler/connector-source";
import { mcpManifestSchema } from "@grasp-os/runtime/connector";
import type {
  Agent,
  AgentDetails,
  AgentDocument,
} from "@grasp-os/shared/agents";
import { isUnderAppsDomain } from "@grasp-os/shared/app-addresses";
import { appProviderSchema } from "@grasp-os/shared/app-provider";
import { actorOf } from "@grasp-os/shared/audit";
import type { SharedSyncPlaces } from "@grasp-os/shared/brain-sync";
import { connectErrors } from "@grasp-os/shared/connect";
import type {
  ConnectionAudienceSetting,
  SharedMailboxSetting,
} from "@grasp-os/shared/connection-audience";
import type { ConnectionPerson } from "@grasp-os/shared/connection-person";
import { connectionScopeSchema } from "@grasp-os/shared/connections";
import type {
  AppRequest,
  AppRequestInput,
  InstalledAccounts,
  ListedConnection,
  RevocationToDo,
} from "@grasp-os/shared/connections";
import { connectionErrors } from "@grasp-os/shared/connections-api";
import type { ConnectionsApi } from "@grasp-os/shared/connections-api";
import { catalogSourceSchema } from "@grasp-os/shared/connector-catalog";
import type {
  CatalogSource,
  CatalogTool,
  OfferedCatalog,
} from "@grasp-os/shared/connector-catalog";
import {
  blockConnectorToolsSchema,
  blockSuiteToolsSchema,
  connectionToolChoicesRequestSchema,
  connectorToolsRequestSchema,
  suiteToolsRequestSchema,
} from "@grasp-os/shared/connector-tools";
import type {
  ConnectionToolChoices,
  ConnectorTools,
} from "@grasp-os/shared/connector-tools";
import {
  addConnectorSchema,
  builtInClientSchema,
  connectorIdSchema,
  connectorRequestSchema,
  connectorSuggestionSchema,
  publicServerUrlSchema,
  websiteSchema,
} from "@grasp-os/shared/connectors";
import type {
  ServerCheck,
  ServerSearch,
  SuggestionState,
} from "@grasp-os/shared/connectors";
import type { CodedError } from "@grasp-os/shared/errors";
import { connectionIdSchema } from "@grasp-os/shared/ids";
import { errorFields, log } from "@grasp-os/shared/log";
import { isAdmin, requireAdmin, roleErrors } from "@grasp-os/shared/roles";
import type { StephenReach } from "@grasp-os/shared/stephen-reach";
import type { ToolClassSetting } from "@grasp-os/shared/tool-classes";
import { waitUntil } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import {
  listAgentDetails,
  listOwnAgents,
  readAgentDetails,
} from "../agents/builder.ts";
import {
  listAgentDocuments,
  removeAgentDocument,
} from "../agents/documents.ts";
import {
  auditedBatch,
  keepAuditEvent,
  outboxedIfChanged,
} from "../audit/outbox.ts";
import { signInConfig } from "../auth/config.ts";
import { eraseCaptures } from "../brain/origins.ts";
import { pickSyncPlaces, readSyncPlaces } from "../brain/sync-picks.ts";
import { fenceDisconnect } from "../brain/sync/disconnects.ts";
import {
  readStephenReach,
  setStephenPlace,
  setStephenReach,
} from "../channels/stephen-reach.ts";
import { hiddenConnectors, users } from "../db/core/schema.ts";
import { inList } from "../db/d1.ts";
import { insertWhere } from "../db/insert-where.ts";
import { adminReaches } from "../http/console-signed.ts";
import {
  relayedAuthorizationUrl,
  startOAuthConnection,
} from "../http/oauth-relay.ts";
import {
  requireStillAdmin,
  stillAdmin,
  stillAdminSql,
} from "../organization/admin.ts";
import { memberNamesOf } from "../organization/member-names.ts";
import { withPerson } from "../rpc/session-check.ts";
import type { SessionCheck } from "../rpc/session-check.ts";
import { CoreRpcTarget } from "../rpc/target.ts";
import {
  PlatformBoundError,
  platformRunner,
} from "../sandbox/platform-sandbox.ts";
import { SandboxUnavailableError } from "../sandbox/sandboxed.ts";
import { listAppRequests, requestApp } from "../staff/catalog-requests.ts";
import {
  readConnectionAudiences,
  recheckConnectionSources,
  setConnectionAudience,
  sharedFor,
} from "./audiences.ts";
import { onOrigin } from "./callback.ts";
import { mayHoldCapturesOf } from "./captures/key.ts";
import {
  closeOnDisconnect,
  eraseBrainReads,
  mayHoldReadsOf,
} from "./captures/shared-reads.ts";
import { connectorBuildSchema } from "./connector-build.ts";
import { entryKey } from "./hidden-connectors.ts";
import { catalogListing, requireOffered } from "./offered.ts";
import { connectionAccessOf } from "./owners.ts";
import { personOf } from "./person.ts";
import { tenantOf } from "./provider-tenant.ts";
import { pointSharedMailbox, readSharedMailboxes } from "./shared-mailboxes.ts";
import {
  allowReadToolsAs,
  classesOnIn,
  consentAsked,
  isSuiteProvider,
  readToolClasses,
  setToolChoicesAs,
  setToolClass,
  toSuite,
  withClassesOff,
  withdrawReadsChangedSince,
} from "./tool-classes.ts";

// Connecting accounts, as core's part in it: the signed-in person's API
// over `/rpc` (the callback a provider sends the browser back to is
// callback.ts, what is offered offered.ts).
// Everything else is connect's: the flow's state and PKCE verifier, and the
// tokens, which never come to core (threat model R1). Core says who the
// person is, read from their session on each request, and where the
// deployment is (its origin and its tenant at the provider, both from
// deployment config, never from a request).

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
 * Erases what the Brain kept through `connectionId`
 * (connections/captures/capture.ts) once `person` disconnected it, in the
 * background (`waitUntil`), when it is their own connection of a kind capture
 * keeps reads from (`mayHoldCapturesOf`). The disconnect never waits on it:
 * should it fail, it is logged, and the drain of connect's audit outbox erases
 * them before the disconnect's event leaves it
 * (connections/captures/erasures.ts), which also records the erasure. Until it
 * ran, a read under way may still land in the connection's group, and goes with
 * it.
 */
const eraseCapturesSoon = async (
  env: Env,
  person: ConnectionPerson,
  connectionId: string
): Promise<void> => {
  try {
    const [owner] = await connectionAccessOf(env, [connectionId]);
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
    const sharedIds = listed.flatMap(({ id, ownerUserId }) =>
      ownerUserId === null ? [id] : []
    );
    const [names, holdingShared, inAudience] = await Promise.all([
      memberNamesOf(this.#env, [
        ...new Set(listed.flatMap(({ connectedBy }) => connectedBy ?? [])),
      ]),
      // A shared connection the Brain may hold reads of
      // (connections/captures/shared-reads.ts): its disconnect erases them, so
      // the page says so, as for a person's own (`mayHoldCapturesOf`). Said to
      // admins alone, who disconnect and erase it: a member outside its
      // audience learns nothing of it.
      isAdmin(person.role)
        ? mayHoldReadsOf(this.#env, sharedIds)
        : new Set<string>(),
      sharedIds.length === 0
        ? new Set<string>()
        : sharedFor(this.#env, person.userId),
    ]);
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
      ...(connection.ownerUserId === null && inAudience.has(connection.id)
        ? { inAudience: true as const }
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
    // Someone removed keeps their name here: only a membership says they
    // are still in the company.
    const current = await memberNamesOf(this.#env, ids);
    // A personal connection's owner by name, as admins see members.
    return listed.map((each) => ({
      ...each,
      ownerName:
        each.ownerUserId === null
          ? null
          : (names.get(each.ownerUserId) ?? null),
      ownerIsMember: each.ownerUserId !== null && current.has(each.ownerUserId),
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
      toSuite({ source, provider })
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
    // The classes on for anyone: which of a new suite connection's
    // reads it starts allowed (connect's calls/tool-choices.ts), taken back for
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
    // Read again after the build, right before connect takes core's word
    // for the role: one demoted meanwhile adds nothing.
    if (!(await stillAdmin(this.#env, person.userId))) {
      return await refuse(roleErrors.create("role.forbidden"));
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
   * (connect's src/connectors/connector-removal.ts). What core keeps by the
   * connector or its connections follows from connect's record of it
   * (clock/audit-drains.ts), but that its shared connections' records in the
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
   * audits what changed (connect's src/connectors/connector-suggestions.ts).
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
   * signed-in person (connect's src/mcp/server-lookup.ts): connect checks the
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
    const [owner] = await connectionAccessOf(this.#env, [connectionId]);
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
    // (connections/captures/shared-reads.ts, connections/captures/erasures.ts).
    // A close that fails fails the disconnect, so it is never answered as done
    // while its records can still be read: disconnecting again is safe, as
    // connect answers an already stopped connection as not revoked, and the
    // close runs again.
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
    // no forget of one of its captures, and no sync, writes anything from
    // then on, whenever connect's record of it is drained
    // (brain/sync/disconnects.ts `fenceDisconnect`). Last, so a close that
    // fails holds back none of the work above; it fails the disconnect, and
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
      const admin = stillAdminSql(this.#env, identity);
      const [changed] = await (entry.offered
        ? auditedBatch(this.#env, db, [
            db.delete(hiddenConnectors).where(and(thisEntry, admin)),
            event,
          ])
        : auditedBatch(this.#env, db, [
            insertWhere(
              db,
              hiddenConnectors,
              {
                source: entry.source,
                connectorId: entry.id,
                hiddenBy: identity.userId,
                hiddenAt: new Date(),
              },
              admin
            ).onConflictDoNothing(),
            event,
          ]));
      if (changed.meta.changes === 0) {
        await requireStillAdmin(this.#env, identity);
      }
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

  async agentDocuments(agentId: unknown): Promise<AgentDocument[]> {
    return await withPerson(
      this.#check,
      async (identity) => await listAgentDocuments(this.#env, identity, agentId)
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
