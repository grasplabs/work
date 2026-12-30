import { isPaid } from "@grasp-os/runtime/connector";
import { connectErrors } from "@grasp-os/shared/connect";
import {
  connectionAccessMax,
  connectionOwnersSchema,
} from "@grasp-os/shared/connections";
import type {
  ConnectionAccess,
  ConnectionOwner,
  PersonalAccount,
} from "@grasp-os/shared/connections";
import { identifierSchema } from "@grasp-os/shared/ids";
import { sourceReaderProviders } from "@grasp-os/shared/source-readers";
import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import { keptToolClasses } from "../calls/tool-rules.ts";
import { connections, connectors } from "../db/schema.ts";
import {
  atItsAddress,
  offAddress,
  shownStatus,
} from "../mcp/server-providers.ts";
import { releaseManifest } from "./bundled-connectors.ts";

// The connection registry: which connections exist, whose they are, and
// which MCP server carries out their actions.

export type Connection = typeof connections.$inferSelect;

/**
 * The connection a call may use: it exists, it is someone's personal
 * connection only if the call acts for that person, and it is active. Never
 * more than the person (R5): a personal connection holds one person's own
 * account, so an App or agent acting for anyone else can't reach it, even
 * with a permission for it. Its connector, if a built-in, is at the address
 * the release names (`atItsAddress`).
 */
export const usableConnection = async (
  db: D1Database,
  connectionId: string,
  onBehalfOf: string
): Promise<Connection> => {
  const found = await drizzle(db)
    .select({ connection: connections, url: connectors.url })
    .from(connections)
    .leftJoin(connectors, eq(connectors.id, connections.server))
    .where(eq(connections.id, connectionId))
    .get();
  if (found === undefined) {
    throw connectErrors.create("connect.connection_not_found");
  }
  const { connection, url } = found;
  // Before the status, so nobody else learns anything about it.
  if (
    connection.scope === "personal" &&
    connection.ownerUserId !== onBehalfOf
  ) {
    throw connectErrors.create("connect.not_owner");
  }
  if (connection.status !== "active") {
    throw connectErrors.create("connect.connection_inactive");
  }
  // Nor is one whose connector is a built-in at an address the release no
  // longer names: it is to be connected again, and nothing of it is used
  // or changed until someone does (mcp/server-providers.ts `atItsAddress`).
  if (
    connection.serverKind === "connector" &&
    url !== null &&
    !atItsAddress({ id: connection.server, url })
  ) {
    throw connectErrors.create("connect.connection_inactive");
  }
  return connection;
};

/**
 * Of the tools of a connection to `server`, those this release's connectors
 * declare paid (runtime's `isPaid`): among `listed`, what its server was
 * last read to offer, or, without it, the connector's own. None for a
 * connector that isn't the release's.
 */
const paidToolsOf = (
  server: string,
  listed: Record<string, unknown> | undefined
): string[] => {
  const manifest = releaseManifest(server);
  return manifest === undefined
    ? []
    : Object.keys(listed ?? manifest.actions).filter((tool) =>
        isPaid(manifest, tool)
      );
};

/**
 * A single read of the fields that decide access. Bind the IDs as one
 * list so two pages cannot describe states that never held together. Each
 * status as shown (`shownStatus`): an active connection to a built-in at
 * an address the release no longer names is to be connected again.
 */
export const connectionAccess = async (
  env: Env,
  request: unknown
): Promise<ConnectionAccess[]> => {
  const ids = connectErrors.parse(
    "connect.invalid",
    z.array(identifierSchema).max(connectionAccessMax),
    request
  );
  if (ids.length === 0) {
    return [];
  }
  const rows = await drizzle(env.DB)
    .select({
      id: connections.id,
      ownerUserId: connections.ownerUserId,
      status: connections.status,
      source: connections.serverKind,
      server: connections.server,
      provider: connections.provider,
    })
    .from(connections)
    .where(
      sql`${connections.id} IN (SELECT value FROM json_each(${JSON.stringify(ids)}))`
    );
  // Its status as `connectionOwners` shows it.
  const off = await offAddress(
    env.DB,
    rows.flatMap(({ source, server }) =>
      source === "connector" ? [server] : []
    )
  );
  return rows.map(({ server, ...row }) => ({
    ...row,
    status: shownStatus(
      row.status,
      row.source === "connector" && off.has(server)
    ),
  }));
};

/**
 * Whose each connection `request` names is (`ConnectApi.connectionOwners`),
 * disconnected ones too: what an App read through a connection before it
 * was disconnected is still its owner's alone. With what it is (its
 * source and provider) and its account: its ID, name, email address and
 * the other addresses it receives mail at, which core records with the
 * mail a workflow run sends through it, and, for one to a connector, the
 * class of each tool it offers, by its list as kept; and which of its
 * tools are paid (`paidToolsOf`). One whose connector is at an address
 * the release no longer names is shown to be connected again, with no
 * tool (mcp/server-providers.ts `offAddress`). Unknown IDs are left out.
 */
export const connectionOwners = async (
  env: Env,
  request: unknown
): Promise<ConnectionOwner[]> => {
  const db = env.DB;
  const ids = connectErrors.parse(
    "connect.invalid",
    connectionOwnersSchema,
    request
  );
  if (ids.length === 0) {
    return [];
  }
  const rows = await drizzle(db)
    .select({
      id: connections.id,
      ownerUserId: connections.ownerUserId,
      status: connections.status,
      source: connections.serverKind,
      server: connections.server,
      provider: connections.provider,
      accountId: connections.accountId,
      accountName: connections.accountName,
      accountEmail: connections.accountEmail,
      accountAddresses: connections.accountAddresses,
      accountSenders: connections.accountSenders,
      scope: connections.scope,
    })
    .from(connections)
    .where(inArray(connections.id, ids));
  const ofConnectors = rows.filter(({ source }) => source === "connector");
  // One whose connector is at an address the release no longer names is
  // to be connected again, and offers none of the tools kept there.
  const [connectorClasses, off] = await Promise.all([
    keptToolClasses(db, ofConnectors),
    offAddress(
      db,
      ofConnectors.map(({ server }) => server)
    ),
  ]);
  const keptClasses = (id: string, isOff: boolean) =>
    isOff ? {} : (connectorClasses.get(id) ?? {});
  return rows.map(
    ({ accountAddresses, accountSenders, scope: _scope, server, ...row }) => {
      const isOff = row.source === "connector" && off.has(server);
      const toolClasses =
        row.source === "connector" ? keptClasses(row.id, isOff) : undefined;
      const paidTools = paidToolsOf(server, toolClasses);
      return {
        ...row,
        status: shownStatus(row.status, isOff),
        accountAddresses: accountAddresses ?? [],
        accountSenders: accountSenders ?? [],
        toolClasses,
        ...(paidTools.length === 0 ? {} : { paidTools }),
      };
    }
  );
};

/** The person `personalAccounts` is asked about: core's user ID. */
const accountsOwnerSchema = z.string().min(1);

/**
 * The suite accounts the person `request` names connected as their own
 * (`ConnectApi.personalAccounts`), disconnected ones too, each saying
 * whether it still is: connections connect made itself (`native`), pinned
 * to the company's tenant, whose account it took from the provider's
 * verified ID token at connecting (credentials/oauth.ts). One a token renewal
 * lost (`needs_reauth`) is still connected. Its address only as the provider
 * last confirmed it, and when (`verifiedEmail`, credentials/providers.ts
 * `confirmAddress`): Google's; Entra's address is not verified, so none
 * for Microsoft. Its groups as the last whole read of them said, and when
 * (sync/reader-groups.ts).
 */
export const personalAccounts = async (
  db: D1Database,
  request: unknown
): Promise<PersonalAccount[]> => {
  const userId = connectErrors.parse(
    "connect.invalid",
    accountsOwnerSchema,
    request
  );
  const rows = await drizzle(db)
    .select({
      connectionId: connections.id,
      provider: connections.provider,
      tenant: connections.tenant,
      accountId: connections.accountId,
      verifiedEmail: connections.verifiedEmail,
      verifiedEmailAt: connections.verifiedEmailAt,
      pastVerifiedEmails: connections.pastVerifiedEmails,
      readerGroups: connections.readerGroups,
      readerGroupsAt: connections.readerGroupsAt,
      status: connections.status,
    })
    .from(connections)
    .where(
      and(
        eq(connections.ownerUserId, userId),
        eq(connections.scope, "personal"),
        eq(connections.serverKind, "native"),
        inArray(connections.provider, [...sourceReaderProviders]),
        isNotNull(connections.tenant),
        isNotNull(connections.accountId)
      )
    );
  return rows.flatMap(
    ({
      connectionId,
      provider,
      tenant,
      accountId,
      verifiedEmail,
      verifiedEmailAt,
      pastVerifiedEmails,
      readerGroups,
      readerGroupsAt,
      status,
    }) =>
      tenant === null || accountId === null
        ? []
        : [
            {
              connectionId,
              provider,
              tenant,
              accountId,
              verifiedEmail,
              verifiedEmailAt: verifiedEmailAt?.getTime() ?? null,
              pastVerifiedEmails: pastVerifiedEmails ?? [],
              groups: readerGroups ?? [],
              groupsReadAt: readerGroupsAt?.getTime() ?? null,
              connected: status !== "disconnected",
            },
          ]
  );
};

/**
 * A connection's past addresses once its confirmed address becomes
 * `next`, as SQL for the update that sets it: the address it held is
 * kept (`past_verified_emails`) when `next` replaces or clears it, once
 * however often it comes back, so its person's erasure still finds it. Read in the same statement, before the
 * update changes it.
 */
export const pastAddressesAfter = (next: string | null): SQL =>
  sql`CASE WHEN ${connections.verifiedEmail} IS NOT NULL AND ${connections.verifiedEmail} IS NOT ${next}
      AND NOT EXISTS (
        SELECT 1 FROM json_each(coalesce(${connections.pastVerifiedEmails}, '[]'))
        WHERE value = ${connections.verifiedEmail}
      )
    THEN json_insert(coalesce(${connections.pastVerifiedEmails}, '[]'), '$[#]', ${connections.verifiedEmail})
    ELSE ${connections.pastVerifiedEmails} END`;
