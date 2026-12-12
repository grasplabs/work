import type {
  ConnectorManifest,
  ContractMajors,
} from "@grasp-os/runtime/connector";
import { clientConnectorIdSchema } from "@grasp-os/shared/connect";

import { nativeConnector } from "./bundled-connectors.ts";
import type { NativeConnector } from "./bundled-connectors.ts";
import {
  liveClientConnector,
  liveClientManifest,
} from "./client-connectors.ts";
import type { RefusedVersion } from "./client-connectors.ts";
import { releaseOf } from "./connector-isolate.ts";

// How connect finds a connection's connector: one lookup by ID, which
// reads a release's connector from the release, and a client's from its
// live version, which an admin approved (client-connectors.ts
// `liveClientConnector`). Either runs the same way from here on: in a
// fresh isolate with an empty env, the same limits and the same egress
// (connectors.ts). What runs none of its code reads its manifest alone
// (`manifestFor`), never its code. Events and syncs read the release's connectors directly
// (declared-events.ts, sync.ts), as do the lists of all of the release's
// connectors: a client's connector has neither in v1.

/**
 * A native connector, whose code runs in an isolate of its own: not a
 * connection whose `serverKind` is "connector". One caller looks up such a
 * connection's server too: `reachedName` (pending.ts), for a built-in
 * served through its vendor's MCP server, whose title it shows.
 */
export interface Connector extends NativeConnector {
  /**
   * Which build this is: `name+<hash>`, the hash the first 16 hex digits
   * of its code's SHA-256; a client's version's ID. A call of unknown
   * outcome is recovered only by the build that claimed it, so any change
   * of its code (how it tags, finds or repeats) stops recovery of calls
   * the old build claimed.
   */
  release: string;
}

/**
 * Each release connector's build, as `releaseOf` derived it: the build
 * itself, never a promise of it, which would be the request's that made
 * it (no-shared-io).
 */
const releases = new Map<NativeConnector, string>();

/** A connector of this release, with its build (`releaseOf`), kept once. */
const ofRelease = async (connector: NativeConnector): Promise<Connector> => {
  const kept = releases.get(connector);
  if (kept !== undefined) {
    return { ...connector, release: kept };
  }
  const release = await releaseOf(connector);
  releases.set(connector, release);
  return { ...connector, release };
};

/**
 * The connector named `id`, if there is one: a release's, or a client's
 * live version where client connectors run; or a client's live version
 * that isn't run as kept, and why (a call audits it: call.ts).
 */
export const connectorLookup = async (
  env: Env,
  id: string
): Promise<Connector | RefusedVersion | undefined> => {
  if (clientConnectorIdSchema.safeParse(id).success) {
    const live = await liveClientConnector(env, id);
    // A client's connector has no majors stored: its contracts stay at
    // their first until its versions keep them.
    return live === undefined || "refused" in live
      ? live
      : { ...live, majors: {} };
  }
  const native = nativeConnector(id);
  return native === undefined ? undefined : await ofRelease(native);
};

/** The connector `connectorLookup` finds for `id`, if it runs. */
export const connectorFor = async (
  env: Env,
  id: string
): Promise<Connector | undefined> => {
  const found = await connectorLookup(env, id);
  return found === undefined || "refused" in found ? undefined : found;
};

/** A connector's manifest, build and majors, without its code. */
export interface ConnectorManifestOf {
  manifest: ConnectorManifest;
  /** Its build, as `Connector` says. */
  release: string;
  /** The majors of its contracts, as `NativeConnector` says. */
  majors: ContractMajors;
}

/**
 * The manifest of the connector `connectorFor` finds for `id`, and its
 * build, for what runs none of its code: a client's read without its code
 * (client-connectors.ts `liveClientManifest`). None where `connectorFor`
 * finds none or a refused one, but a client's version whose code changed
 * under its approval: only what runs the code reads and hashes it.
 */
export const manifestFor = async (
  env: Env,
  id: string
): Promise<ConnectorManifestOf | undefined> => {
  if (clientConnectorIdSchema.safeParse(id).success) {
    const live = await liveClientManifest(env, id);
    // A client's connector has no majors stored: its contracts stay at
    // their first until its versions keep them.
    return live === undefined || "refused" in live
      ? undefined
      : { manifest: live.manifest, release: live.release, majors: {} };
  }
  const native = nativeConnector(id);
  if (native === undefined) {
    return undefined;
  }
  const { manifest, release, majors } = await ofRelease(native);
  return { manifest, release, majors };
};

/** Each connector's manifest by its ID, looked up once (`manifestsFor`). */
export type Manifests = (id: string) => Promise<ConnectorManifest | undefined>;

/**
 * The manifests `manifestFor` finds, each connector's looked up once
 * however often it is asked for: for one request's list, whose rows share
 * a few connectors. Made per request, never kept between them.
 */
export const manifestsFor = (env: Env): Manifests => {
  const found = new Map<string, Promise<ConnectorManifest | undefined>>();
  return async (id) => {
    const kept = found.get(id);
    if (kept !== undefined) {
      return await kept;
    }
    const looking = (async () => {
      const each = await manifestFor(env, id);
      return each?.manifest;
    })();
    found.set(id, looking);
    return await looking;
  };
};
