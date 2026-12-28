import type { AuditEvent } from "@grasp-os/shared/audit";
import { errorName } from "@grasp-os/shared/log";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import type { Held } from "../audit/outbox.ts";
import { appIntegrations, hiddenConnectors } from "../db/core/schema.ts";
import { inList } from "../db/d1.ts";

// What core keeps by a connector's ID once an admin removed it (connect's
// src/connectors/connector-removal.ts): whether it is offered, and the Apps a
// builder added it to by hand, where nobody could take it off any more, as the
// catalog no longer names it, while it still counted to the App's limit.
// Both go before connect's record of the removal leaves its outbox
// (clock/audit-drains.ts). What an agent may use stays (`agent_apps`): an agent
// with no app left there may use any, so taking away its last would give
// it more; the row names an ID no later connector gets. Permissions are on
// connections, and end as they do at any disconnect.

/** The connector a removal names, if `event` is one that happened. */
const removedConnectorOf = (event: AuditEvent): string | undefined =>
  event.action === "connector.removed" &&
  event.detail.outcome === "ok" &&
  typeof event.detail.connector === "string"
    ? event.detail.connector
    : undefined;

/**
 * Deletes what core keeps of every connector removed among `events`: the
 * removals are held for the next drain when it fails.
 */
export const forgetRemovedConnectors = async (
  env: Pick<Env, "DB">,
  events: readonly AuditEvent[]
): Promise<Held> => {
  const removed = events.flatMap((event) => {
    const connector = removedConnectorOf(event);
    return connector === undefined ? [] : [{ event, connector }];
  });
  if (removed.length === 0) {
    return { ids: [], errors: [] };
  }
  const db = drizzle(env.DB);
  const ids = removed.map(({ connector }) => connector);
  try {
    await db.batch([
      db
        .delete(hiddenConnectors)
        .where(
          and(
            eq(hiddenConnectors.source, "connector"),
            inList(hiddenConnectors.connectorId, ids)
          )
        ),
      db
        .delete(appIntegrations)
        .where(
          and(
            eq(appIntegrations.source, "connector"),
            inList(appIntegrations.connectorId, ids)
          )
        ),
    ]);
    return { ids: [], errors: [] };
  } catch (error) {
    return {
      ids: removed.map(({ event }) => event.id),
      errors: [errorName(error)],
    };
  }
};
