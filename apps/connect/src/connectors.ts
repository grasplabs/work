import { contentRowsOf, manifestMethod } from "@grasp-os/runtime/connector";
import type {
  ActionManifest,
  EventManifest,
  Route,
  SyncManifest,
} from "@grasp-os/runtime/connector";
import type { CapabilityClaims } from "@grasp-os/shared/capability";
import { connectErrors } from "@grasp-os/shared/connect";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { errorFields, log } from "@grasp-os/shared/log";
import { exports } from "cloudflare:workers";

import type { NativeConnector } from "./bundled-connectors.ts";
import { endRun, openRun, writesIn } from "./call-writes.ts";
import type { Connection } from "./connections.ts";
import { loadConnector } from "./connector-isolate.ts";
import { connectorFor } from "./connector-lookup.ts";
import type { EgressProps } from "./egress.ts";
import { callTimeoutMs, mcpServer, nativeResponseBytes } from "./mcp.ts";
import type {
  McpServer,
  McpTool,
  McpToolResult,
  NativeMcpServer,
} from "./mcp.ts";
import { freesKey } from "./policy.ts";
import { connectorCredentialFor } from "./tokens.ts";

// Native connectors: our own MCP servers (packages/connectors), shipped in
// connect's release (build.ts) and run each in an isolate of its own
// through the Worker Loader. The isolate has an empty env, can't import
// connect's, and reaches the network only through the egress handler
// (egress.ts), whose props carry this call's token and the requests the
// called action declares. The token stays in connect: the connector's code
// never sees it (threat model R1, R9, EG1).
//
// Every call loads its own isolate (`LOADER.load`, not a cached `get`):
// the loader keeps an isolate's `globalOutbound` for as long as it keeps
// the isolate, so a cached one would send a later call's requests with an
// earlier call's token, for another connection or person. A fresh isolate
// also leaves nothing from one call in module state for the next (EG5).
//
// Whatever a connector logs stays in its isolate: connector-isolate.ts
// loads it silenced (GRA-940).

/** The build of connector `name` whose code's SHA-256 is `codeSha256`. */
export const releaseNamed = (name: string, codeSha256: string): string =>
  `${name}+${codeSha256.slice(0, 16)}`;

/** The build a connector's code makes (`nativeRelease`). */
export const releaseOf = async ({
  manifest,
  code,
}: NativeConnector): Promise<string> =>
  releaseNamed(manifest.name, await sha256Hex(code));

/**
 * Each connector's release, as `nativeRelease` derived it: the release
 * itself, never a promise of it, which would be the request's that made
 * it (no-shared-io).
 */
const releases = new Map<NativeConnector, string>();

/**
 * Which build of a connector this is: `name+<hash>`, the hash the first
 * 16 hex characters of its bundled code's SHA-256. A call of unknown
 * outcome is recovered only by the build that claimed it, so any change
 * of its code (how it tags, finds or repeats) stops recovery of calls the
 * old build claimed.
 */
export const nativeRelease = async (
  connector: NativeConnector
): Promise<string> => {
  const kept = releases.get(connector);
  if (kept !== undefined) {
    return kept;
  }
  const release = await releaseOf(connector);
  releases.set(connector, release);
  return release;
};

/** The URL connect's MCP client posts to; the isolate answers any. */
const connectorEndpoint = "https://connector.internal/mcp";

/**
 * The manifest connector `code` makes, as its server answers it in a
 * fresh isolate that reaches nothing (`manifestMethod`), read by the MCP
 * client with its own cap (a manifest is a few kilobytes): unchecked, for
 * its caller to check. Undefined when the code doesn't load or answer, or
 * answers more than that.
 */
export const manifestIn = async (
  loader: WorkerLoader,
  code: string
): Promise<unknown> => {
  try {
    const entrypoint = loadConnector(loader, code, null).getEntrypoint();
    return await mcpServer(
      connectorEndpoint,
      async (request) => await entrypoint.fetch(request)
    ).send(manifestMethod, {});
  } catch {
    return undefined;
  }
};

/** An action of a native connector, as its manifest declares it. */
export interface NativeAction {
  connector: NativeConnector;
  declared: ActionManifest;
  /** The action as connect's policy reads a tool (policy.ts). */
  tool: McpTool;
}

/**
 * The action `action` of the native connector `connection` names, from its
 * manifest alone: nothing is loaded and no token is read. Refuses a
 * connector `connectorFor` doesn't find, one for another provider than the
 * connection's (its token must never go to another provider's hosts), and
 * an action the connector doesn't declare.
 */
export const nativeAction = async (
  env: Env,
  connection: Connection,
  action: string
): Promise<NativeAction> => {
  const connector = await connectorFor(env, connection.server);
  if (connector?.manifest.provider !== connection.provider) {
    throw connectErrors.create("connect.server_unavailable");
  }
  const { actions } = connector.manifest;
  const declared = Object.hasOwn(actions, action) ? actions[action] : undefined;
  if (declared === undefined) {
    throw connectErrors.create("connect.action_not_found");
  }
  return {
    connector,
    declared,
    tool: {
      name: action,
      readOnly: declared.readOnly,
      resourceField: declared.resource ?? undefined,
      inputProperties: declared.input,
      ...(declared.mail === undefined ? {} : { mail: true as const }),
    },
  };
};

/**
 * Whether a write answered `status` was refused before it acted, so that
 * a call saying something that frees its key (policy.ts `freesKey`) after
 * that write went out is believed: a 429 or a 403. What is guarded
 * against is the connector's code, which chooses what it says and the
 * request it sends, but not what its vendor answers. The SDK frees a key
 * after a write only for a 429, a 403 with `Retry-After`, or a
 * connector's own `isThrottled`, each a 403 in this repo (Google's names
 * its reason only in the body, which egress doesn't read); it reports a
 * 401 or a 403 as access refused. No other 4xx is believed: a 401 may
 * follow a write that acted (egress.ts, threat model LG9), and a
 * connector may pick a request its vendor carries out in part and answers
 * 400 (a batch that isn't atomic). A vendor that acts and still answers
 * 429 or 403 is believed.
 */
const writeRefused = (status: number): boolean =>
  status === 429 || status === 403;

/**
 * A result of a call whose outcome is unknown, whatever it said, by what
 * its writes' object saw (call-writes.ts): its connector sent a request
 * after its write, answered while its write was out or had no answer, or
 * said it did nothing, or was refused access, after a write that went out
 * and that its vendor didn't refuse (`writeRefused`). Its key is spent,
 * and it is never sent again under it unless its action declares a
 * recovery (call.ts `recover`).
 */
const writeUnknown: McpToolResult = {
  output: JSON.stringify(
    "The connector's write went out, and what it did is unknown: it didn't wait for its write, sent a request after it, or said it did nothing or was refused access though its vendor didn't refuse the write"
  ),
  provenance: [],
  isError: true,
  notPerformed: false,
  outcomeUnknown: true,
  effectAbsent: false,
  change: undefined,
};

/**
 * A result of a call whose run its object couldn't open: nothing of its
 * connector's code ran, so it did nothing, and its key is free to try
 * again (call.ts).
 */
const writesUnopened: McpToolResult = {
  output: JSON.stringify(
    "Connect couldn't get this call ready just now: nothing was done. Try again in a moment."
  ),
  provenance: [],
  isError: true,
  notPerformed: true,
  outcomeUnknown: false,
  effectAbsent: false,
  change: undefined,
};

/**
 * A native connector's server in a fresh isolate, one run of it, its
 * egress `props`, read up to `maxBytes` an answer within `timeoutMs` in
 * all, which is also how long its egress stays open. A run whose routes
 * can write is opened in its object (call-writes.ts) as the server is
 * called, and ended when it has answered: nothing of the connector's code
 * goes out after that, and a call whose run ended unknown, or that says
 * something that frees its key after a write that went out and wasn't
 * refused (`writeRefused`), is of unknown outcome.
 */
const serverWith = (
  env: Env,
  { code }: NativeConnector,
  props: Omit<EgressProps, "run" | "expiresAt">,
  maxBytes = nativeResponseBytes,
  timeoutMs = callTimeoutMs
): NativeMcpServer => {
  const run = crypto.randomUUID();
  // The egress closes when connect's MCP client gives up on the call.
  const expiresAt = Date.now() + timeoutMs;
  const entrypoint = loadConnector(
    env.LOADER,
    code,
    exports.ConnectorEgress({ props: { ...props, run, expiresAt } })
  ).getEntrypoint();
  const server = mcpServer(
    connectorEndpoint,
    async (request) => await entrypoint.fetch(request),
    maxBytes,
    timeoutMs
  );
  if (!writesIn(props.routes)) {
    return server;
  }
  // Only a call: a sync page, an event poll and a sign-in's address read
  // run on routes that only read (their manifests' rules), so they never
  // get here. Opened only as the server is called: a server opened and
  // never called (a call answered from its stored row) leaves no run
  // behind.
  return {
    ...server,
    call: async (name, input, meta) => {
      try {
        await openRun(env, run, expiresAt);
      } catch (error) {
        // Nothing of the connector's code ran: the call did nothing.
        log.warn("call.writes_unopened", errorFields(error));
        return writesUnopened;
      }
      let result: McpToolResult;
      try {
        result = await server.call(name, input, meta);
      } catch (error) {
        await endRun(env, run);
        throw error;
      }
      const ending = await endRun(env, run);
      if (
        ending === "no_write" ||
        (ending !== "unknown" &&
          (!freesKey(result) || writeRefused(ending.wrote)))
      ) {
        return result;
      }
      log.warn("call.write_unknown", {
        connector: props.connector,
        callId: props.callId,
        action: name,
      });
      return writeUnknown;
    },
  };
};

/**
 * A native connector's server in a fresh isolate, its egress held to
 * `routes`, read up to `maxBytes` an answer within `timeoutMs` in all.
 */
const isolateServer = async (
  env: Env,
  connection: Connection,
  connector: NativeConnector,
  egress: Pick<EgressProps, "callId" | "routes" | "values" | "joint">,
  maxBytes = nativeResponseBytes,
  timeoutMs = callTimeoutMs
): Promise<NativeMcpServer> =>
  serverWith(
    env,
    connector,
    {
      connector: connector.manifest.name,
      connectionId: connection.id,
      hosts: connector.manifest.hosts,
      credentialHosts: connector.manifest.credentialHosts,
      ...egress,
      ...(await connectorCredentialFor(env, connection.id)),
    },
    maxBytes,
    timeoutMs
  );

/**
 * The most an answer read for a sign-in's addresses may be, in bytes, the
 * vendor's and the connector's alike: a profile or a list of addresses,
 * never a file.
 */
const addressesAnswerBytes = 64 * 1024;

/**
 * How long reading a sign-in's addresses may take in all: the person
 * waits on it to connect, and a read that takes longer is one that failed.
 */
const addressesTimeoutMs = 10_000;

/**
 * The server that reads the addresses of the account a sign-in just
 * signed in, with its new `credential`, in a fresh isolate of
 * `connector`: its egress lets through only the reads its sign-in
 * declares for them (`addresses` in its manifest), each answer small,
 * within `addressesTimeoutMs`. It is on no connection: a rate limit the
 * reads meet pauses none, the account's own either, as a sign-in's
 * lookup never has.
 */
export const addressesServer = (
  env: Env,
  connector: NativeConnector,
  routes: readonly Route[],
  credential: EgressProps["credential"],
  connectionHosts: Readonly<Record<string, string>>
): NativeMcpServer =>
  serverWith(
    env,
    connector,
    {
      connector: connector.manifest.name,
      connectionId: null,
      callId: `addresses-${crypto.randomUUID()}`,
      hosts: connector.manifest.hosts,
      credentialHosts: connector.manifest.credentialHosts,
      connectionHosts: { ...connectionHosts },
      routes: [...routes],
      values: {},
      credential,
      answerBytes: addressesAnswerBytes,
    },
    addressesAnswerBytes,
    addressesTimeoutMs
  );

/**
 * The MCP server for one call of a native action, in a fresh isolate of
 * its connector. Only now is the connection's token read: every policy
 * check that can refuse the call has passed by then. The egress lets
 * through only the action's routes, with a path segment named after its
 * resource property bound to the resource the capability names.
 */
export const nativeServer = async (
  env: Env,
  connection: Connection,
  { connector, declared }: NativeAction,
  claims: Pick<CapabilityClaims, "jti" | "resource">,
  routes: ActionManifest["routes"] = declared.routes
): Promise<McpServer> =>
  await isolateServer(env, connection, connector, {
    callId: claims.jti,
    routes,
    values:
      declared.resource === null || claims.resource === null
        ? {}
        : { [declared.resource]: claims.resource },
  });

/**
 * The server for one poll of an event or a sync (`declared`) its
 * `action` carries (declared-events.ts), in a fresh isolate of
 * `connector`, as `nativeServer` opens one for a call of the action: the
 * egress lets through only the action's routes and a sync's own, with the
 * action's resource's path segment bound to `resource` in each, and adds
 * the connection's credential only where a call's would get it. Both
 * close after `timeoutMs`, and it reads answers of `maxBytes` at most.
 */
export const eventServer = async (
  env: Env,
  connection: Connection,
  connector: NativeConnector,
  { action, declared }: { action: ActionManifest; declared: EventManifest },
  resource: string | null,
  maxBytes: number,
  timeoutMs: number
): Promise<NativeMcpServer> =>
  await isolateServer(
    env,
    connection,
    connector,
    {
      callId: `event-${crypto.randomUUID()}`,
      routes: [...action.routes, ...(declared.routes ?? [])],
      values:
        action.resource === null || resource === null
          ? {}
          : { [action.resource]: resource },
    },
    maxBytes,
    timeoutMs
  );

/**
 * The server for one read of the details of a page of a sync of Brain
 * items `declared` of `connector` (declared-syncs.ts `readSyncPage`), in a
 * fresh isolate: the egress lets through only what a poll of it may send
 * (`eventServer`) and its details routes, the read action's resource bound
 * to `resource`, and each details route's `{item}` and an ID's parts bound
 * together to one of `ids`, the page's record IDs (`contentRowsOf`). No
 * free parameter.
 */
export const detailsServer = async (
  env: Env,
  connection: Connection,
  connector: NativeConnector,
  { action, declared }: { action: ActionManifest; declared: EventManifest },
  resource: string | null,
  ids: readonly string[],
  maxBytes: number,
  timeoutMs: number
): Promise<NativeMcpServer> =>
  await isolateServer(
    env,
    connection,
    connector,
    {
      callId: `details-${crypto.randomUUID()}`,
      routes: [...action.routes, ...(declared.routes ?? [])],
      values:
        action.resource === null || resource === null
          ? {}
          : { [action.resource]: resource },
      joint: {
        routes: declared.details?.routes ?? [],
        rows: contentRowsOf(declared.content?.itemId ?? [], ids),
      },
    },
    maxBytes,
    timeoutMs
  );

/**
 * The server for one content read of a sync of Brain items `declared` of
 * `connector`, in a fresh isolate: the egress lets through only what a
 * poll of it may send (`eventServer`) and its content routes, with the
 * read action's resource bound to `resource`, and each content route's
 * `{item}` and the parts its shapes split an ID into (`content.itemId`)
 * bound together, each request to one of `ids` (`contentRowsOf`), the
 * records the source's index holds (declared-syncs.ts `readSyncContent`);
 * its free parameter (`content.free`) only last, under those.
 */
export const contentServer = async (
  env: Env,
  connection: Connection,
  connector: NativeConnector,
  { action, declared }: { action: ActionManifest; declared: EventManifest },
  resource: string | null,
  ids: readonly string[]
): Promise<NativeMcpServer> =>
  await isolateServer(
    env,
    connection,
    connector,
    {
      callId: `content-${crypto.randomUUID()}`,
      routes: [...action.routes, ...(declared.routes ?? [])],
      values:
        action.resource === null || resource === null
          ? {}
          : { [action.resource]: resource },
      joint: {
        routes: declared.content?.routes ?? [],
        rows: contentRowsOf(declared.content?.itemId ?? [], ids),
        ...(declared.content?.free === undefined
          ? {}
          : { free: declared.content.free }),
      },
    },
    // A page's content (8 MiB of JSON, `syncPageLimits.contentBytes`) with
    // room to spare; and connect's hard bound on the read, twice the
    // deadline the SDK hands it (`syncPageLimits.millis`), the rest for
    // loading the isolate and answering.
    nativeResponseBytes,
    callTimeoutMs
  );

/**
 * The server for one read of a declared sync's places (sync.ts), in a
 * fresh isolate of `connector`: the egress lets through only the routes
 * its listing declares (`PlacesManifest.routes`), each path parameter
 * unbound and one segment, whatever its code sends. None of them can
 * match a declared request of the sync or its action (the manifest's
 * `routesOverlap` rule); what else they reach is held by review of the
 * release's connectors, the only ones that list places.
 */
export const placesServer = async (
  env: Env,
  connection: Connection,
  connector: NativeConnector,
  routes: readonly Route[]
): Promise<NativeMcpServer> =>
  await isolateServer(env, connection, connector, {
    callId: `places-${crypto.randomUUID()}`,
    routes: [...routes],
    values: {},
  });

/**
 * The server for one native sync page of `connector` (sync.ts), in a
 * fresh isolate: the egress lets through only the sync's routes, with a
 * `{place}` path segment bound to `place`. GRA-2311 removes it with the
 * native syncs; a declared sync is polled through `eventServer`.
 */
export const syncServer = async (
  env: Env,
  connection: Connection,
  connector: NativeConnector,
  routes: SyncManifest["routes"],
  place: string
): Promise<NativeMcpServer> =>
  await isolateServer(env, connection, connector, {
    callId: `sync-${crypto.randomUUID()}`,
    routes: [...routes],
    values: { place },
  });
