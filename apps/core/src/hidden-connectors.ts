import { connectionAccessMax } from "@grasp-os/shared/connections";
import { catalogSourceSchema } from "@grasp-os/shared/connector-catalog";
import type { CatalogSource } from "@grasp-os/shared/connector-catalog";
import { drizzle } from "drizzle-orm/d1";

import { connectionAccessOf } from "./connection-owners.ts";
import { hiddenConnectors } from "./db/core/schema.ts";

// Which catalog entries an admin hid (`hidden_connectors`), and which
// connections are to one: what hiding stops is in offered-connections.ts. A module
// of its own, so the Brain's sync (brain/sync/) and the workflows' events
// (workflows/connector-events.ts) ask it without importing the connections.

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
 * Those of the connections `ids` that are to one of `entries` (their
 * keys): a call of connect for each `connectionAccessMax` of them, none
 * where there are no entries. `charge` hears of the calls before they are
 * made.
 */
export const connectionsTo = async (
  env: Env,
  entries: ReadonlySet<string>,
  ids: readonly string[],
  charge?: (calls: number) => void
): Promise<ReadonlySet<string>> => {
  const asked = entries.size === 0 ? [] : [...new Set(ids)];
  charge?.(Math.ceil(asked.length / connectionAccessMax));
  const access = await connectionAccessOf(env, asked);
  return new Set(
    access.flatMap(({ id, source, provider }) =>
      entries.has(entryKey(source, provider)) ? [id] : []
    )
  );
};

/**
 * Those of the connections `ids` that are to an entry an admin hid: one
 * query, then `connectionsTo`, each charged before it is made.
 */
export const hiddenAmong = async (
  env: Env,
  ids: readonly string[],
  charge?: (calls: number) => void
): Promise<ReadonlySet<string>> => {
  charge?.(1);
  return await connectionsTo(env, await hiddenEntries(env), ids, charge);
};
