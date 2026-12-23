import {
  catalogSourceSchema,
  connectionOwnersMax,
} from "@grasp-os/shared/connect";
import type { CatalogSource } from "@grasp-os/shared/connect";
import { drizzle } from "drizzle-orm/d1";

import { connectionOwnersOf } from "./connection-owners.ts";
import { hiddenConnectors } from "./db/core/schema.ts";

// Which catalog entries an admin hid (`hidden_connectors`), and which
// connections are to one: what hiding stops is in connections.ts. A module
// of its own, so the Brain's sync (brain/sync.ts) and the workflows' events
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
 * Those of the connections `ids` that are to an entry an admin hid. One
 * query, and only where something is hidden, a call of connect for each
 * `connectionOwnersMax` of them: `charge` hears of each before it is made.
 */
export const hiddenAmong = async (
  env: Env,
  ids: readonly string[],
  charge?: (calls: number) => void
): Promise<ReadonlySet<string>> => {
  charge?.(1);
  const hidden = await hiddenEntries(env);
  const asked = hidden.size === 0 ? [] : [...new Set(ids)];
  charge?.(Math.ceil(asked.length / connectionOwnersMax));
  const owners = await connectionOwnersOf(env, asked);
  return new Set(
    owners.flatMap(({ id, source, provider }) =>
      hidden.has(entryKey(source, provider)) ? [id] : []
    )
  );
};
