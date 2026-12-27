import { appLimits } from "@grasp-os/shared/app-limits";
import { appErrors } from "@grasp-os/shared/apps";
import type {
  AppConnector,
  AppConnectorReason,
  AppConnectorsApi,
} from "@grasp-os/shared/apps";
import { actorOf } from "@grasp-os/shared/audit";
import { catalogEntryRefSchema } from "@grasp-os/shared/connector-catalog";
import type { CatalogEntryRef } from "@grasp-os/shared/connector-catalog";
import type { Identity } from "@grasp-os/shared/rpc";
import { and, eq, ne, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { auditedBatch, outboxedIfChanged } from "../audit/outbox.ts";
import { entryKey } from "../connections/hidden-connectors.ts";
import { connectionAccessOf } from "../connections/owners.ts";
import { appConnectors, permissions } from "../db/core/schema.ts";
import { insertWhere } from "../db/insert-where.ts";
import { withPerson } from "../rpc/session-check.ts";
import type { SessionCheck } from "../rpc/session-check.ts";
import { CoreRpcTarget } from "../rpc/target.ts";
import { stillBuiltBy } from "./access.ts";
import { appFor, stillBuiltApp } from "./apps.ts";

// The connectors an App works with, as its cards and settings show them:
// the catalog entries of the connections it holds a permission on (asked
// for or granted, as its Connectors tab counts them), and those its
// builders added by hand for what it needs besides. Adding one is a note
// on the App: it grants nothing, connects nothing and asks for nothing,
// so the App's code still asks for a permission to use it. Listed to
// anyone with a role in the App, as entries only: which connection, and
// whose, stays with those who may list its permissions.

/** The rows of App `app`'s connector `entry`, as a condition. */
const rowOf = (app: string, entry: CatalogEntryRef) =>
  and(
    eq(appConnectors.appId, app),
    eq(appConnectors.source, entry.source),
    eq(appConnectors.connectorId, entry.id)
  );

/** The connections App `app` holds a permission on, asked for or granted. */
const heldConnections = async (env: Env, app: string): Promise<string[]> => {
  const rows = await drizzle(env.DB)
    .selectDistinct({ id: permissions.objectId })
    .from(permissions)
    .where(
      and(
        eq(permissions.subjectType, "app"),
        eq(permissions.subjectId, app),
        eq(permissions.objectType, "connection"),
        ne(permissions.status, "revoked")
      )
    );
  return rows.map(({ id }) => id);
};

/**
 * App `app`'s connectors, each once with why it is the App's, by source
 * and ID; the page puts them in the catalog's order. A connection since
 * disconnected, or one connect doesn't know, names none.
 */
export const listConnectors = async (
  env: Env,
  by: Identity,
  app: unknown
): Promise<AppConnector[]> => {
  const found = await appFor(env, by, app, "user");
  const [added, held] = await Promise.all([
    drizzle(env.DB)
      .select({
        source: appConnectors.source,
        id: appConnectors.connectorId,
      })
      .from(appConnectors)
      .where(eq(appConnectors.appId, found.id)),
    heldConnections(env, found.id),
  ]);
  const owners = await connectionAccessOf(env, held);
  const byKey = new Map<string, AppConnector>();
  const note = (entry: CatalogEntryRef, why: AppConnectorReason): void => {
    const key = entryKey(entry.source, entry.id);
    const known = byKey.get(key);
    if (known === undefined) {
      byKey.set(key, { ...entry, why: [why] });
    } else if (!known.why.includes(why)) {
      known.why.push(why);
    }
  };
  for (const { source, provider, status } of owners) {
    if (status !== "disconnected") {
      note({ source, id: provider }, "permission");
    }
  }
  // A row of a source the catalog no longer has names no entry.
  for (const row of added) {
    const entry = catalogEntryRefSchema.safeParse(row);
    if (entry.success) {
      note(entry.data, "added");
    }
  }
  return [...byKey.entries()]
    .toSorted(([one], [other]) => (one < other ? -1 : 1))
    .map(([, connector]) => connector);
};

/**
 * Adds `entry` to App `app`'s connectors by hand, for its builders, at
 * most `appLimits.addedConnectors` of them. Adding one it has changes
 * and records nothing; otherwise audited as `app.integration.added`.
 */
export const addConnector = async (
  env: Env,
  by: Identity,
  app: unknown,
  input: unknown
): Promise<void> => {
  const found = await appFor(env, by, app, "builder");
  const entry = appErrors.parse("app.invalid", catalogEntryRefSchema, input);
  const db = drizzle(env.DB);
  const count = sql`(SELECT count(*) FROM ${appConnectors} WHERE ${appConnectors.appId} = ${found.id})`;
  const [inserted] = await auditedBatch(env, db, [
    insertWhere(
      db,
      appConnectors,
      {
        appId: found.id,
        source: entry.source,
        connectorId: entry.id,
        addedBy: by.userId,
        addedAt: new Date(),
      },
      sql`${count} < ${appLimits.addedConnectors}
          AND ${stillBuiltBy(env, by, found.id)}`
    )
      .onConflictDoNothing()
      .returning({ appId: appConnectors.appId }),
    outboxedIfChanged(db, {
      actor: actorOf(by),
      action: "app.integration.added",
      target: { type: "app", id: found.id },
      detail: { source: entry.source, provider: entry.id },
    }),
  ]);
  if (inserted.length > 0) {
    return;
  }
  // Removed meanwhile (removal.ts), or no longer theirs to build:
  // nothing is added to it.
  await stillBuiltApp(env, by, found.id);
  const there = await db
    .select({ appId: appConnectors.appId })
    .from(appConnectors)
    .where(rowOf(found.id, entry))
    .get();
  if (there === undefined) {
    throw appErrors.create("app.connectors_full");
  }
};

/**
 * Takes `entry`, added by hand, off App `app`'s connectors, for its
 * builders: its permissions, if it holds any, stay. Taking off one it
 * doesn't have changes and records nothing; otherwise audited as
 * `app.integration.removed`.
 */
export const removeConnector = async (
  env: Env,
  by: Identity,
  app: unknown,
  input: unknown
): Promise<void> => {
  const found = await appFor(env, by, app, "builder");
  const entry = appErrors.parse("app.invalid", catalogEntryRefSchema, input);
  const db = drizzle(env.DB);
  const [removed] = await auditedBatch(env, db, [
    db
      .delete(appConnectors)
      .where(and(rowOf(found.id, entry), stillBuiltBy(env, by, found.id)))
      .returning({ appId: appConnectors.appId }),
    outboxedIfChanged(db, {
      actor: actorOf(by),
      action: "app.integration.removed",
      target: { type: "app", id: found.id },
      detail: { source: entry.source, provider: entry.id },
    }),
  ]);
  if (removed.length === 0) {
    await stillBuiltApp(env, by, found.id);
  }
};

/** A signed-in person's `apps.connectors`. */
export class AppConnectorsRpc
  extends CoreRpcTarget
  implements AppConnectorsApi
{
  readonly #env: Env;
  readonly #check: SessionCheck;

  constructor(env: Env, check: SessionCheck) {
    super();
    this.#env = env;
    this.#check = check;
  }

  async list(app: string): Promise<AppConnector[]> {
    return await withPerson(
      this.#check,
      async (by) => await listConnectors(this.#env, by, app)
    );
  }

  async add(app: string, entry: CatalogEntryRef): Promise<void> {
    await withPerson(this.#check, async (by) => {
      await addConnector(this.#env, by, app, entry);
    });
  }

  async remove(app: string, entry: CatalogEntryRef): Promise<void> {
    await withPerson(this.#check, async (by) => {
      await removeConnector(this.#env, by, app, entry);
    });
  }
}
