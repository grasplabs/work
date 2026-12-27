import { actorOf } from "@grasp-os/shared/audit";
import { connectErrors } from "@grasp-os/shared/connect";
import type { ConnectionPerson } from "@grasp-os/shared/connection-person";
import type {
  ConnectionScope,
  ConnectionSummary,
} from "@grasp-os/shared/connections";
import { connectionErrors } from "@grasp-os/shared/connections-api";
import type {
  CatalogEntry,
  CatalogSource,
} from "@grasp-os/shared/connector-catalog";
import { permissionErrors } from "@grasp-os/shared/permissions";
import { isAdmin } from "@grasp-os/shared/roles";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { keepAuditEvent } from "../audit/outbox.ts";
import { hiddenConnectors } from "../db/core/schema.ts";
import { entryKey, hiddenAmong, hiddenEntries } from "./hidden-connectors.ts";

// Which catalog entries are offered: every one, but those an admin hid
// (`hidden_connectors`). Core decides it, as the only caller that starts a
// flow at connect: a hidden entry isn't listed to anyone but admins, and
// starting to connect it is refused and recorded, whoever asks. Nobody uses
// a connection to it either: core signs no call of one, whoever makes it
// (`requireOfferedUse`, asked where every capability is signed,
// bindings/bindings.ts `capabilityFor`), takes no events from one
// (workflows/connector-events.ts) and has the Brain read none
// (brain/sync/connections.ts `brainConnections`). Hiding never touches the
// connection itself, its account, the permissions on it or what the Brain has
// of it, so all of it works again once the entry is offered again;
// disconnecting is separate.

/**
 * Which catalog entries `role`'s catalog lists (`listedTo`): every one to
 * an admin, who chooses what is offered; to anyone else, those an admin
 * hasn't hidden. With the keys of those hidden (`hidden`), for an admin's
 * view of what is offered. The one rule for whatever names an entry to a
 * person: the catalog, an entry's tools, a workflow step's app.
 */
export const catalogListing = async (
  env: Env,
  role: string
): Promise<{
  hidden: ReadonlySet<string>;
  listedTo: (source: CatalogSource, id: string) => boolean;
}> => {
  const hidden = await hiddenEntries(env);
  return {
    hidden,
    listedTo: (source, id) =>
      isAdmin(role) || !hidden.has(entryKey(source, id)),
  };
};

/**
 * The catalog's entries, each with whether an admin hid it: what isn't
 * hidden is what can be connected here, as everyone but an admin sees the
 * catalog.
 */
export const catalogEntries = async (
  env: Env
): Promise<(CatalogEntry & { hidden: boolean })[]> => {
  const [catalog, hidden] = await Promise.all([
    env.CONNECT.catalog(),
    hiddenEntries(env),
  ]);
  return catalog.entries.map((entry) => ({
    ...entry,
    hidden: hidden.has(entryKey(entry.source, entry.id)),
  }));
};

/** Whether an admin hid the entry `source` `id`. */
const isHidden = async (
  env: Env,
  source: CatalogSource,
  id: string
): Promise<boolean> => {
  const hidden = await drizzle(env.DB)
    .select({ id: hiddenConnectors.connectorId })
    .from(hiddenConnectors)
    .where(
      and(
        eq(hiddenConnectors.source, source),
        eq(hiddenConnectors.connectorId, id)
      )
    )
    .get();
  return hidden !== undefined;
};

/**
 * Refuses (`connect.not_offered`) any use of the connection `connectionId`
 * while an admin hides its entry, whoever it is for, admins included.
 */
export const requireOfferedUse = async (
  env: Env,
  connectionId: string
): Promise<void> => {
  const hidden = await hiddenAmong(env, [connectionId]);
  if (hidden.has(connectionId)) {
    throw connectErrors.create("connect.not_offered");
  }
};

/**
 * The connections among `listed`, what connect lists for the person, with
 * one of `statuses`, of entries an admin hasn't hidden: `active` ones are
 * the `offeredConnections`; `needs_reauth` ones are those that can be
 * connected again, which a hidden entry's can't (above). For a caller
 * that needs that list itself too, so connect is asked once.
 */
export const offeredAmong = async <C extends ConnectionSummary>(
  env: Env,
  listed: readonly C[],
  statuses: readonly ("active" | "needs_reauth")[] = ["active"]
): Promise<C[]> => {
  const hidden = await hiddenEntries(env);
  return listed.filter(
    (connection) =>
      connection.status !== "disconnected" &&
      statuses.includes(connection.status) &&
      !hidden.has(entryKey(connection.source, connection.provider))
  );
};

/**
 * The connections `person` may have their chat's agent ask for
 * (chat-connections.ts): their own personal ones and the shared ones, as
 * connect lists them, active, of entries an admin hasn't hidden. Hiding an
 * entry stops new requests for it and grants of those waiting, as it stops
 * new connections and every use of those made, as above.
 */
export const offeredConnections = async (
  env: Env,
  person: ConnectionPerson
): Promise<ConnectionSummary[]> =>
  await offeredAmong(env, await env.CONNECT.listConnections(person));

/**
 * Refuses `connectionId` unless it is one of `person`'s
 * `offeredConnections`: what a chat's request for it needs to be granted.
 */
export const requireOfferedConnection = async (
  env: Env,
  person: ConnectionPerson,
  connectionId: string
): Promise<void> => {
  const offered = await offeredConnections(env, person);
  if (!offered.some(({ id }) => id === connectionId)) {
    throw permissionErrors.create("permission.invalid", {
      issues: [
        "object.connectionId: It is no longer connected, or no longer offered.",
      ],
    });
  }
};

/**
 * Refuses to start connecting the entry `source` `id`, as a `scope`
 * connection, while it is hidden, and records the refusal as connect
 * records its own (`provider`, `scope`, `outcome`, `reason`): someone went
 * around the catalog they were shown.
 */
export const requireOffered = async (
  env: Env,
  person: ConnectionPerson,
  {
    source,
    id,
    scope,
  }: { source: CatalogSource; id: string; scope: ConnectionScope }
): Promise<void> => {
  if (!(await isHidden(env, source, id))) {
    return;
  }
  await keepAuditEvent(env, drizzle(env.DB), {
    actor: actorOf(person),
    action: "connection.connect",
    detail: {
      source,
      provider: id,
      scope,
      outcome: "refused",
      reason: "connection.not_offered",
    },
  });
  throw connectionErrors.create("connection.not_offered");
};
