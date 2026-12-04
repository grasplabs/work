import { sha256Hex } from "@grasp-os/shared/encoding";

import { nativeConnector } from "./bundled-connectors.ts";
import type { NativeConnector } from "./bundled-connectors.ts";

// How connect finds a connection's connector: one lookup by ID, which
// reads only the release's connectors for now. Events and syncs read the
// release's connectors directly (declared-events.ts, sync.ts), as do the
// lists of all of the release's connectors.

/** The build a connector's code makes (`Connector`'s `release`). */
export const releaseOf = async ({
  manifest,
  code,
}: NativeConnector): Promise<string> => {
  const hash = await sha256Hex(code);
  return `${manifest.name}+${hash.slice(0, 16)}`;
};

/**
 * Each release connector's build, as `connectorFor` derived it: the build
 * itself, never a promise of it, which would be the request's that made
 * it (no-shared-io).
 */
const releases = new Map<NativeConnector, string>();

/** A connector as connect runs it: its manifest, its code and its build. */
export interface Connector extends NativeConnector {
  /**
   * Which build it is: `name+<hash>`, the hash the first 16 hex
   * characters of its code's SHA-256. A call of unknown outcome is
   * recovered only by the build that claimed it, so any change of its
   * code (how it tags, finds or repeats) stops recovery of calls the old
   * build claimed.
   */
  release: string;
}

/** The connector named `id`, if there is one. */
export const connectorFor = async (
  _env: Env,
  id: string
): Promise<Connector | undefined> => {
  const connector = nativeConnector(id);
  if (connector === undefined) {
    return undefined;
  }
  let release = releases.get(connector);
  if (release === undefined) {
    release = await releaseOf(connector);
    releases.set(connector, release);
  }
  return { ...connector, release };
};
