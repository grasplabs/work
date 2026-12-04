import { nativeConnector } from "./bundled-connectors.ts";
import type { NativeConnector } from "./bundled-connectors.ts";

// How connect finds a connection's connector: one lookup by ID, which
// reads only the release's connectors for now. Events and syncs read the
// release's connectors directly (declared-events.ts, sync.ts), as do the
// lists of all of the release's connectors.

/**
 * A native connector, whose code runs in an isolate of its own: not a
 * connection whose `serverKind` is "connector". One caller looks up such a
 * connection's server too: `reachedName` (pending.ts), for a built-in
 * served through its vendor's MCP server, whose title it shows.
 */
export type Connector = NativeConnector;

/** The connector named `id`, if there is one. */
export const connectorFor = async (
  _env: Env,
  id: string
): Promise<Connector | undefined> => await Promise.resolve(nativeConnector(id));
