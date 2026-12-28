import { connectErrors } from "@grasp-os/shared/connect";
import { connectionErrors } from "@grasp-os/shared/connections-api";
import {
  connectorRequestSchema,
  urlConnectorIdSchema,
} from "@grasp-os/shared/connectors";
import type { ConnectorRequest } from "@grasp-os/shared/connectors";
import { mapConcurrently } from "@grasp-os/shared/map-concurrently";
import { isAdmin, roleErrors } from "@grasp-os/shared/roles";
import { and, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { recordEventIf } from "../audit.ts";
import { heldDeletions } from "../calls/held-deletions.ts";
import { stop } from "../credentials/oauth.ts";
import { giveUpOwed } from "../credentials/owed-revokes.ts";
import type { RevocationServer } from "../credentials/revocations.ts";
import {
  connections,
  connectorBlockedTools,
  connectors,
  connectorVersions,
  oauthFlows,
  pendingActions,
  tokenRevocations,
} from "../db/schema.ts";
import { connectorRow } from "../mcp/server-providers.ts";
import { auditRefusal, connectionEvent } from "./connection-audit.ts";

// Removing a connector an admin made from a URL (mcp/mcp-connectors.ts
// `addConnector`), with every connection to it. From its threat model:
//
// - Someone who isn't an admin removes one, or an admin removes another
//   kind by naming its ID (a built-in of the release, a suite, a connector
//   built in Grasp): the role and the kind of ID are checked here, as
//   adding checks them, before anything is read; each refusal is recorded.
// - Tokens outlive it: each of its connections that isn't disconnected is
//   stopped as a disconnect stops it (credentials/oauth.ts `stop`), whoever's
//   it is: its grant revoked at the server where that names a revocation
//   endpoint, its tokens, tool list and choices deleted, its held actions
//   dropped. `stop`'s own event for each is what core erases and closes by
//   (core's clock/audit-drains.ts). A revoke the server wouldn't take can't be
//   tried again without the connector, which holds the endpoint and the
//   client: the sealed copies kept for it go with the connector, and the
//   revokes end given up, for the company's admins to make by hand
//   (credentials/revocations-by-hand.ts). The connector's client secret goes
//   with its row.
// - Its server hangs, and the removal with it until it is cut off: once it
//   didn't answer a revoke in time, or answered with an error of its own,
//   it isn't asked again in this removal; the rest end as above at once.
// - A connection made as it is removed: the connector goes only in a
//   statement that finds no connection left to it, and what it stopped is
//   read again until that holds. From then on none can be made: a sign-in
//   started, finished or mended, and a key kept, each check in their own
//   write that the connector's row still stands (credentials/oauth.ts
//   `flowStands`, `serverStill`). Flows under way go in the same transaction.
// - A call under way: it reads its connection, its credential and the
//   connector's row before it sends (mcp/mcp-connectors.ts `serverFor`), and
//   is refused once any is gone; one already sent ends as it does when its
//   connection is disconnected under it.
// - Someone keeps connecting so it never goes: a few turns, then the admin
//   is told (`connection.connector_in_use`).
// - It fails halfway, or two admins remove it at once, and what the Brain
//   kept through a shared connection stays open as nobody was told of it:
//   the connections stopped so far stay stopped, each on record, and the
//   connector stays, so removing it again goes on, and drops the actions
//   a disconnect that died left held. Whoever asks is answered every
//   shared connection there was, not those their own call stopped, and is
//   answered the same once it is gone, so when core can't close them the
//   admin asks again. (Core closes them by connect's record of each
//   disconnect too, whoever asks.)
// - Removed, with nothing to say who did: one `connector.removed` event in
//   the transaction that deletes the row, so of two admins at once one
//   removes it and is recorded.
// - A later connector takes over what this one was granted: every ID is
//   made at random (core's `addConnector`), so the same URL added again is
//   another connector. Its blocks and its state go with it. Its version
//   stays, which holds the name and address it was made from and no
//   secret, and which nothing runs without the row: what is left of it
//   (a revoke to make by hand, a call of unknown outcome) is named by it.

/** How many of its connections are stopped at once: a request to its server each. */
const stopsAtOnce = 5;

/** How often connections made meanwhile are stopped before the admin is told. */
const turnsAtMost = 5;

/** The connections to connector `id` that aren't disconnected. */
const liveOf = (id: string) =>
  and(
    eq(connections.serverKind, "connector"),
    eq(connections.server, id),
    ne(connections.status, "disconnected")
  );

/** How many accounts are connected through a connector, anyone's: for an admin. */
export const connectorAccounts = async (
  env: Env,
  request: unknown
): Promise<number> => {
  const { person, connector } = connectionErrors.parse(
    "connection.invalid",
    connectorRequestSchema,
    request
  );
  if (!isAdmin(person.role)) {
    throw roleErrors.create("role.forbidden");
  }
  return await drizzle(env.DB).$count(connections, liveOf(connector));
};

/** The connections there ever were to connector `id`. */
const allOf = (id: string) =>
  and(eq(connections.serverKind, "connector"), eq(connections.server, id));

/**
 * Every shared connection there was to connector `id`, whichever call
 * stopped it: for core to close, which changes nothing of one closed.
 */
const sharedOf = async (env: Env, id: string): Promise<string[]> => {
  const shared = await drizzle(env.DB)
    .select({ id: connections.id })
    .from(connections)
    .where(and(allOf(id), eq(connections.scope, "shared")));
  return shared.map((each) => each.id);
};

/** Whether a connector made from a URL had `id`: its version outlives it. */
const wasMade = async (env: Env, id: string): Promise<boolean> =>
  (await drizzle(env.DB).$count(
    connectorVersions,
    and(eq(connectorVersions.connector, id), isNull(connectorVersions.number))
  )) > 0;

/**
 * Stops every connection to connector `id` there is now, asking `server`,
 * the connector's, for each revoke.
 */
const stopConnections = async (
  env: Env,
  person: ConnectorRequest["person"],
  id: string,
  server: RevocationServer
): Promise<void> => {
  const live = await drizzle(env.DB)
    .select()
    .from(connections)
    .where(liveOf(id));
  await mapConcurrently(
    live,
    stopsAtOnce,
    async (connection) =>
      await stop(env, person, connection, { connectorRemoved: true }, server)
  );
};

/**
 * Deletes connector `id`, at `host`, with its state, if no connection to it
 * is left, and records it: whether it did. The event doesn't say how many
 * connections went with it: this call may be a retry that stopped none of
 * them, and nothing stored says which an earlier one did. Each one's own
 * event does (`connectorRemoved`, its `provider` the connector).
 */
const deleteConnector = async (
  env: Env,
  person: ConnectorRequest["person"],
  { id, host }: { id: string; host: string }
): Promise<boolean> => {
  const db = drizzle(env.DB);
  const itsConnections = db
    .select({ id: connections.id })
    .from(connections)
    .where(allOf(id));
  const owed = inArray(tokenRevocations.connectionId, itsConnections);
  const held = inArray(pendingActions.connectionId, itsConnections);
  return await recordEventIf(
    env,
    connectionEvent(person, "connector.removed", undefined, {
      connector: id,
      host,
      outcome: "ok",
    }),
    {
      from: connectors,
      where: sql`${connectors.id} = ${id} AND NOT EXISTS (SELECT 1 FROM ${connections} WHERE ${liveOf(id)})`,
      counted: {
        revokesGivenUp: sql`SELECT count(*) FROM ${tokenRevocations} WHERE ${owed}`,
        heldDropped: sql`SELECT count(*) FROM ${pendingActions} WHERE ${held}`,
      },
    },
    (recorded) => [
      db.delete(oauthFlows).where(and(eq(oauthFlows.provider, id), recorded)),
      // Left where a disconnect died before it dropped them.
      ...heldDeletions(
        env,
        sql`${and(held, recorded)}`,
        "connection.disconnected"
      ),
      giveUpOwed(db, sql`${and(owed, recorded)}`, "removed"),
      db.delete(tokenRevocations).where(and(owed, recorded)),
      db
        .delete(connectorBlockedTools)
        .where(and(eq(connectorBlockedTools.connectorId, id), recorded)),
      db.delete(connectors).where(and(eq(connectors.id, id), recorded)),
    ]
  );
};

/**
 * Removes a connector made from a URL, for an admin, with every connection
 * to it. Answers every shared one there was, for core to close what the
 * Brain kept through them before it answers; and again for one already
 * removed, so asking once more finishes what core couldn't. Throws
 * `connection.connector_not_removable` for any other kind,
 * `connect.catalog_entry_not_found` for one there never was, and `connection.connector_in_use` when people kept connecting to it.
 */
export const removeConnector = async (
  env: Env,
  request: unknown
): Promise<{ shared: string[] }> => {
  const { person, connector: id } = connectionErrors.parse(
    "connection.invalid",
    connectorRequestSchema,
    request
  );
  const refused = async (reason: string): Promise<void> => {
    await auditRefusal(env, person, "connector.removed", {
      connector: id,
      outcome: "refused",
      reason,
    });
  };
  if (!isAdmin(person.role)) {
    await refused("role.forbidden");
    throw roleErrors.create("role.forbidden");
  }
  if (!urlConnectorIdSchema.safeParse(id).success) {
    await refused("connection.connector_not_removable");
    throw connectionErrors.create("connection.connector_not_removable");
  }
  const server: RevocationServer = { down: false };
  for (let turn = 0; turn < turnsAtMost; turn += 1) {
    // oxlint-disable-next-line no-await-in-loop -- each turn starts where the last ended
    const row = await connectorRow(env.DB, id);
    if (row === undefined) {
      // oxlint-disable-next-line no-await-in-loop -- the last of it
      if (await wasMade(env, id)) {
        // oxlint-disable-next-line no-await-in-loop -- as above
        return { shared: await sharedOf(env, id) };
      }
      throw connectErrors.create("connect.catalog_entry_not_found");
    }
    // oxlint-disable-next-line no-await-in-loop -- as above
    await stopConnections(env, person, id, server);
    if (
      // oxlint-disable-next-line no-await-in-loop -- as above
      await deleteConnector(env, person, { id, host: new URL(row.url).host })
    ) {
      // oxlint-disable-next-line no-await-in-loop -- as above
      return { shared: await sharedOf(env, id) };
    }
  }
  // Gone on the last turn: someone else's removal finished first.
  if ((await connectorRow(env.DB, id)) === undefined) {
    return { shared: await sharedOf(env, id) };
  }
  await refused("connection.connector_in_use");
  throw connectionErrors.create("connection.connector_in_use");
};
