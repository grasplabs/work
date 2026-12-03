import { manifestMethod } from "@grasp-os/runtime/connector";
import type {
  ActionManifest,
  Route,
  SyncManifest,
} from "@grasp-os/runtime/connector";
import type { CapabilityClaims } from "@grasp-os/shared/capability";
import { connectErrors } from "@grasp-os/shared/connect";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { exports } from "cloudflare:workers";

import { nativeConnector } from "./bundled-connectors.ts";
import type { NativeConnector } from "./bundled-connectors.ts";
import type { Connection } from "./connections.ts";
import {
  connectorIsolate,
  isolateOwnerOf,
  loadConnector,
} from "./connector-isolate.ts";
import type { EgressProps } from "./egress.ts";
import { callTimeoutMs, mcpServer } from "./mcp.ts";
import type { McpServer, McpTool, NativeMcpServer } from "./mcp.ts";
import { connectorCredentialFor } from "./tokens.ts";

// Native connectors: our own MCP servers (packages/connectors), shipped in
// connect's release (build.ts) and run in isolates of their own through
// the Worker Loader (connector-isolate.ts). The isolate has an empty env,
// can't import connect's, and has no network of its own: each call hands
// it the egress handler (egress.ts), whose props carry this call's token
// and the requests the called action declares, as its only way out. The
// token stays in connect: the connector's code never sees it (threat model
// R1, R9, EG1).
//
// One isolate of a connector serves a person's calls of it (a shared
// connection's, that connection's), as the egress travels with each call
// rather than in the isolate's `globalOutbound`: a call never reaches
// another call's token, routes or expiry. A person's calls share its
// memory, which connector code keeps nothing in (EG5: connector-isolate.ts).
//
// Whatever a connector logs stays in its isolate: connector-isolate.ts
// loads it silenced (GRA-940).

/** The build a connector's code makes (`nativeRelease`). */
export const releaseOf = async ({
  manifest,
  code,
}: NativeConnector): Promise<string> => {
  const hash = await sha256Hex(code);
  return `${manifest.name}+${hash.slice(0, 16)}`;
};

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

/**
 * Largest answer connect reads from a native connector, in bytes: a read
 * of a file or an attachment carries its content, and runtime/connector
 * keeps that to 8 MiB as JSON (4 MiB of file, in base64 or as escaped
 * text; `contentAs`), with room to spare.
 */
const nativeResponseBytes = 16 * 1024 * 1024;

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
 * The action `action` of the native connector `connection` names, from the
 * release's manifest alone: nothing is loaded and no token is read. Refuses
 * a connector this release doesn't have, one for another provider than the
 * connection's (its token must never go to another provider's hosts), and
 * an action the connector doesn't declare.
 */
export const nativeAction = (
  connection: Connection,
  action: string
): NativeAction => {
  const connector = nativeConnector(connection.server);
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
 * A native connector's server for one call, in the isolate kept for
 * `owner` (`isolateOwnerOf`), or a fresh one for `null`, each request
 * handed the call's egress with `props`, read up to `maxBytes` an answer
 * within `timeoutMs` in all.
 */
const serverWith = (
  env: Env,
  connector: NativeConnector,
  owner: string | null,
  props: EgressProps,
  maxBytes = nativeResponseBytes,
  timeoutMs = callTimeoutMs
): NativeMcpServer => {
  const serve = connectorIsolate(env.LOADER, connector, owner);
  const egress = exports.ConnectorEgress({ props });
  return mcpServer(
    connectorEndpoint,
    async (request) => await serve(request, egress),
    maxBytes,
    timeoutMs
  );
};

/**
 * A native connector's server in its person's isolate, its egress held to
 * `routes`, read up to `maxBytes` an answer within `timeoutMs` in
 * all.
 */
const isolateServer = async (
  env: Env,
  connection: Connection,
  connector: NativeConnector,
  egress: Pick<EgressProps, "callId" | "routes" | "values">,
  maxBytes = nativeResponseBytes,
  timeoutMs = callTimeoutMs
): Promise<NativeMcpServer> =>
  serverWith(
    env,
    connector,
    isolateOwnerOf(connection),
    {
      connector: connector.manifest.name,
      connectionId: connection.id,
      hosts: connector.manifest.hosts,
      credentialHosts: connector.manifest.credentialHosts,
      ...egress,
      ...(await connectorCredentialFor(env, connection.id)),
      // The egress closes when connect's MCP client gives up on the call.
      expiresAt: Date.now() + timeoutMs,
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
    null,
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
      expiresAt: Date.now() + addressesTimeoutMs,
      answerBytes: addressesAnswerBytes,
    },
    addressesAnswerBytes,
    addressesTimeoutMs
  );

/**
 * The MCP server for one call of a native action, in its connector's
 * isolate. Only now is the connection's token read:
 * every policy check that can refuse the call has passed by then. The
 * egress lets through only the action's routes, with a path segment named
 * after its resource property bound to the resource the capability names.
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
 * The server for one poll of an event `action` carries
 * (declared-events.ts), in the isolate of `connector`, as
 * `nativeServer` opens one for a call of the action: the egress lets
 * through only the action's routes, with its resource's path segment
 * bound to `resource`, and adds the connection's credential only where a
 * call's would get it. Both close after `timeoutMs`, and it reads answers
 * of `maxBytes` at most.
 */
export const eventServer = async (
  env: Env,
  connection: Connection,
  connector: NativeConnector,
  action: ActionManifest,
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
      routes: action.routes,
      values:
        action.resource === null || resource === null
          ? {}
          : { [action.resource]: resource },
    },
    maxBytes,
    timeoutMs
  );

/**
 * The server for one sync page of `connector` (sync.ts), in its
 * isolate: the egress lets through only the sync's routes,
 * with a `{place}` path segment bound to `place`.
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
