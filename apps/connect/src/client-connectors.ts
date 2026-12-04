import { importsAsItRuns } from "@grasp-os/compiler/connector-imports";
import { connectorManifestSchema } from "@grasp-os/runtime/connector";
import type { ConnectorManifest } from "@grasp-os/runtime/connector";
import type { AuditDetailValue } from "@grasp-os/shared/audit";
import {
  approveConnectorVersionSchema,
  connectionErrors,
  connectorCodeMaxLength,
  proposeConnectorVersionSchema,
  withdrawConnectorVersionSchema,
} from "@grasp-os/shared/connect";
import type {
  ConnectionPerson,
  ProposedConnectorVersion,
} from "@grasp-os/shared/connect";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { canBuild, isAdmin, roleErrors } from "@grasp-os/shared/roles";
import { and, eq, getTableColumns, inArray, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { oneRow, recordEventIf } from "./audit.ts";
import { auditRefusal, connectionEvent } from "./connection-audit.ts";
import { manifestIn } from "./connectors.ts";
import { clientConnectors, connectorVersions } from "./db/schema.ts";

// A client's connectors (GRA-1378, GRA-2455): connector code a client's
// builders write in Grasp, which core builds and proposes here as a
// version, numbered per connector, and which runs only once an admin
// approves it. This keeps the versions and their approval; running the
// live one is a later issue's.
//
// Threat model, and what holds each:
// - Approved code swapped under its approval: a version never changes
//   once written, is never replaced by a second row of its ID and, a
//   client's, never deleted (migration 0055's triggers); its hash is
//   connect's own, never core's, and its ID carries the hash's first
//   digits.
// - Code that changed between the admin reading it and approving: an
//   approval names the version's number and its code's full hash, and
//   approves only a version that still has both.
// - A live pointer to anything but an approved version of its own
//   connector: the pointer is set only by an approval, in its
//   transaction, and 0055's triggers refuse any other.
// - A proposal posing as another connector, a suite's provider or a
//   built-in: its ID is `cc_` and 32 hex digits, which no other
//   connector's name or provider takes, and its manifest, read from its
//   code here, must be named and provided by that ID.
// - A manifest that answers differently when read again: it is read once
//   per version, in an isolate that reaches nothing, and what is kept is
//   the only one an approval, the connector's tools and its egress ever
//   go by.
// - Two proposals at once: the number is taken in the insert itself, one
//   above the connector's highest, behind a unique index.
// - Approving against withdrawing, approving twice or proposing again
//   after a lost answer: each is one compare-and-set in one transaction
//   with the live pointer and its audit event, and doing it again once it
//   is done is answered as done, with no second event.
// - Code that imports as it runs, or is larger than a D1 row holds:
//   refused before it is loaded.
// - On plain workerd the Worker Loader enforces no CPU limit, so code read
//   there could stall connect (GRA-2352): refused unless the deployment
//   runs on Cloudflare.

/**
 * Most bytes of a version's manifest as kept: with its code (at most
 * `connectorCodeMaxLength`), a row stays within D1's 2 MB.
 */
const manifestMaxBytes = 512 * 1024;

const encoder = new TextEncoder();

/**
 * Whether client connectors can run here: only where the runtime enforces
 * a connector isolate's limits, which is Cloudflare. The admin sets
 * `RUNTIME_PROFILE` on every client's connect; unset (local dev, tests,
 * an install that names no runtime) is not Cloudflare, as `workerd` isn't
 * (GRA-2352): this fails closed.
 */
const clientConnectorsRun = (env: Env): boolean =>
  env.RUNTIME_PROFILE === "cloudflare";

/**
 * Whether `manifest` keeps v1's rules for a client's connector `id`:
 * named and provided by its ID, signing in with an API key, and with no
 * MCP server, syncs, events or addresses of its own. OAuth, logins,
 * syncs and events come later (GRA-1378).
 */
const keepsRules = (manifest: ConnectorManifest, id: string): boolean =>
  manifest.name === id &&
  manifest.provider === id &&
  manifest.signIn?.kind === "api_key" &&
  manifest.mcp === undefined &&
  manifest.catalog === undefined &&
  manifest.addresses === undefined &&
  Object.keys(manifest.syncs ?? {}).length === 0 &&
  Object.keys(manifest.events ?? {}).length === 0;

/** Whether `code`'s module imports as it runs, or can't be read at all. */
const importsOrUnreadable = (code: string): boolean => {
  try {
    return importsAsItRuns(code);
  } catch {
    return true;
  }
};

type VersionAction =
  | "connector.version.proposed"
  | "connector.version.approved"
  | "connector.version.withdrawn";

/** Records `person`'s refused `action`, and throws `refusal`. */
const refuse = async (
  env: Env,
  person: ConnectionPerson,
  action: VersionAction,
  detail: Record<string, AuditDetailValue>,
  refusal: Error & { code: string }
): Promise<never> => {
  await auditRefusal(env, person, action, {
    ...detail,
    outcome: "refused",
    reason: refusal.code,
  });
  throw refusal;
};

/**
 * A version's values by column, as the select of an `INSERT … SELECT`:
 * drizzle names the table's columns in their order, so the values follow
 * that order, each taken by its column's name, and every column has one.
 */
const inColumnOrder = (
  values: Record<keyof typeof connectorVersions.$inferInsert, SQL>
): SQL => {
  const byColumn = new Map<string, SQL>(Object.entries(values));
  return sql.join(
    Object.keys(getTableColumns(connectorVersions)).map((column) => {
      const value = byColumn.get(column);
      if (value === undefined) {
        throw new Error(`Expected a value for ${column}`);
      }
      return value;
    }),
    sql`, `
  );
};

/** The number connector `id`'s next version takes: one above its highest. */
const nextNumberOf = (id: string): SQL =>
  sql`(SELECT COALESCE(MAX(${connectorVersions.number}), 0) + 1 FROM ${connectorVersions} WHERE ${connectorVersions.connector} = ${id})`;

/** Connector `id`'s live version, as a value: null while it has none. */
const liveVersionOf = (id: string): SQL =>
  sql`(SELECT ${clientConnectors.liveVersion} FROM ${clientConnectors} WHERE ${clientConnectors.id} = ${id})`;

/**
 * Keeps a version of client connector `id` that a builder or an admin
 * proposes: core built `code` from its draft. Connect checks the person
 * first, then the code before it loads it (no import as it runs, within a
 * D1 row), then reads its manifest in an isolate that reaches nothing and
 * holds it to v1's rules (`keepsRules`). Its hash is computed here. The
 * connector is written with its first version, and the version as
 * proposed, numbered one above its connector's highest in the same
 * statement, with its event. The version, its number and its hash.
 *
 * Proposing the same code again, as a retry after a lost answer does, is
 * answered with the same version while it waits for approval, and
 * recorded once. Once an admin decided on it, the same code is refused
 * (`connection.connector_version_exists`, with its number): its version is
 * there to approve again, as a new one would only be a copy.
 */
export const proposeConnectorVersion = async (
  env: Env,
  request: unknown
): Promise<ProposedConnectorVersion> => {
  const { person, id, code, compiler } = connectionErrors.parse(
    "connection.invalid",
    proposeConnectorVersionSchema,
    request
  );
  const action = "connector.version.proposed";
  const detail = { connector: id };
  if (!canBuild(person.role)) {
    return await refuse(
      env,
      person,
      action,
      detail,
      roleErrors.create("role.forbidden")
    );
  }
  if (!clientConnectorsRun(env)) {
    return await refuse(
      env,
      person,
      action,
      detail,
      connectionErrors.create("connection.client_connectors_unavailable")
    );
  }
  const invalid = async (): Promise<never> =>
    await refuse(
      env,
      person,
      action,
      detail,
      connectionErrors.create("connection.invalid")
    );
  // Before its code runs at all.
  if (
    encoder.encode(code).byteLength > connectorCodeMaxLength ||
    importsOrUnreadable(code)
  ) {
    return await invalid();
  }
  const read = connectorManifestSchema.safeParse(
    await manifestIn(env.LOADER, code)
  );
  if (
    !read.success ||
    !keepsRules(read.data, id) ||
    encoder.encode(JSON.stringify(read.data)).byteLength > manifestMaxBytes
  ) {
    return await invalid();
  }
  const codeSha256 = await sha256Hex(code);
  const version = `${id}+${codeSha256.slice(0, 16)}`;
  const db = drizzle(env.DB);
  const isNew = sql`NOT EXISTS (SELECT 1 FROM ${connectorVersions} WHERE ${connectorVersions.id} = ${version})`;
  const recorded = await recordEventIf(
    env,
    connectionEvent(person, action, undefined, {
      ...detail,
      version,
      codeSha256,
      compiler,
      outcome: "ok",
    }),
    // Counted before the insert, in its transaction: the number it takes.
    { from: oneRow, where: isNew, counted: { number: nextNumberOf(id) } },
    [
      db.insert(clientConnectors).values({ id }).onConflictDoNothing(),
      db.insert(connectorVersions).select(
        sql`SELECT ${inColumnOrder({
          id: sql`${version}`,
          connector: sql`${id}`,
          source: sql`NULL`,
          code: sql`${code}`,
          manifest: sql`${JSON.stringify(read.data)}`,
          provenance: sql`${JSON.stringify({ from: "client", compiler })}`,
          number: nextNumberOf(id),
          status: sql`'proposed'`,
          codeSha256: sql`${codeSha256}`,
          approvedBy: sql`NULL`,
          approvedAt: sql`NULL`,
          createdBy: sql`${person.userId}`,
          createdAt: sql`${Date.now()}`,
        })} WHERE ${isNew}`
      ),
    ]
  );
  // A version's number and hash never change; only its status does.
  const [kept] = await db
    .select({
      number: connectorVersions.number,
      status: connectorVersions.status,
      codeSha256: connectorVersions.codeSha256,
    })
    .from(connectorVersions)
    .where(eq(connectorVersions.id, version));
  if (kept?.number === null || kept?.number === undefined) {
    throw new Error("Expected the proposed version to be kept");
  }
  // Another code whose hash starts with the same 16 digits: not this one.
  if (kept.codeSha256 !== codeSha256) {
    return await invalid();
  }
  if (!recorded && kept.status !== "proposed") {
    return await refuse(
      env,
      person,
      action,
      { ...detail, version, number: kept.number },
      connectionErrors.create("connection.connector_version_exists", {
        number: kept.number,
      })
    );
  }
  return { id: version, number: kept.number, codeSha256 };
};

/**
 * Approves version `number` of client connector `id`, for an admin, and
 * makes it the connector's live version, all in one transaction with its
 * event: any version of the connector but the live one, proposed,
 * approved before (an older one, to go back to it) or withdrawn, while
 * its code is still the code whose full hash the admin was shown. The
 * version live before stays approved, superseded. Its event names who
 * proposed it beside who approved it, and the version it replaced.
 * Approving the version that is live already is done, with no second
 * event: a retry of an approval whose answer was lost.
 *
 * An admin may approve a version they proposed themselves: a company may
 * have one admin. To refuse it, add `ne(connectorVersions.createdBy,
 * person.userId)` to `approvable`; that one condition is the whole rule.
 */
export const approveConnectorVersion = async (
  env: Env,
  request: unknown
): Promise<void> => {
  const { person, id, number, codeSha256 } = connectionErrors.parse(
    "connection.invalid",
    approveConnectorVersionSchema,
    request
  );
  const action = "connector.version.approved";
  const detail = { connector: id, number };
  // Before anything is read.
  if (!isAdmin(person.role)) {
    return await refuse(
      env,
      person,
      action,
      detail,
      roleErrors.create("role.forbidden")
    );
  }
  if (!clientConnectorsRun(env)) {
    return await refuse(
      env,
      person,
      action,
      detail,
      connectionErrors.create("connection.client_connectors_unavailable")
    );
  }
  const version = `${id}+${codeSha256.slice(0, 16)}`;
  const named = and(
    eq(connectorVersions.id, version),
    eq(connectorVersions.connector, id),
    eq(connectorVersions.number, number),
    eq(connectorVersions.codeSha256, codeSha256)
  );
  const approvable = and(
    named,
    sql`${connectorVersions.id} IS NOT ${liveVersionOf(id)}`
  );
  if (named === undefined || approvable === undefined) {
    throw new Error("Expected a condition");
  }
  const db = drizzle(env.DB);
  const recorded = await recordEventIf(
    env,
    connectionEvent(person, action, undefined, {
      ...detail,
      version,
      codeSha256,
      outcome: "ok",
    }),
    {
      from: connectorVersions,
      where: approvable,
      // Read before the writes: who proposed it, and what was live.
      counted: {
        proposedBy: sql`${connectorVersions.createdBy}`,
        replaced: liveVersionOf(id),
      },
    },
    [
      // The status first: a live version is an approved one (0055's
      // triggers). Then the pointer, under the same condition.
      db
        .update(connectorVersions)
        .set({
          status: "approved",
          approvedBy: person.userId,
          approvedAt: new Date(),
        })
        .where(approvable),
      db
        .update(clientConnectors)
        .set({ liveVersion: version })
        .where(
          and(
            eq(clientConnectors.id, id),
            sql`EXISTS (SELECT 1 FROM ${connectorVersions} WHERE ${approvable})`
          )
        ),
    ]
  );
  if (recorded) {
    return;
  }
  const [live] = await db
    .select({ id: connectorVersions.id })
    .from(connectorVersions)
    .where(and(named, sql`${connectorVersions.id} IS ${liveVersionOf(id)}`));
  if (live === undefined) {
    await refuse(
      env,
      person,
      action,
      detail,
      connectionErrors.create("connection.connector_version_stale")
    );
  }
};

/**
 * Withdraws version `number` of client connector `id`: a proposed one,
 * for whoever proposed it or an admin; an approved one, for an admin.
 * Withdrawing the live version leaves the connector with none until an
 * admin approves one: nothing falls back to an older one, which may be
 * what was wrong. All in one transaction with its event; the pointer is
 * cleared only while it is still this version, so an approval of another
 * in between stands. Withdrawing a withdrawn version is done, with no
 * second event.
 */
export const withdrawConnectorVersion = async (
  env: Env,
  request: unknown
): Promise<void> => {
  const { person, id, number } = connectionErrors.parse(
    "connection.invalid",
    withdrawConnectorVersionSchema,
    request
  );
  const action = "connector.version.withdrawn";
  const detail = { connector: id, number };
  if (!canBuild(person.role)) {
    return await refuse(
      env,
      person,
      action,
      detail,
      roleErrors.create("role.forbidden")
    );
  }
  if (!clientConnectorsRun(env)) {
    return await refuse(
      env,
      person,
      action,
      detail,
      connectionErrors.create("connection.client_connectors_unavailable")
    );
  }
  const admin = isAdmin(person.role);
  const withdrawable = and(
    eq(connectorVersions.connector, id),
    eq(connectorVersions.number, number),
    admin
      ? inArray(connectorVersions.status, ["proposed", "approved"])
      : and(
          eq(connectorVersions.status, "proposed"),
          eq(connectorVersions.createdBy, person.userId)
        )
  );
  if (withdrawable === undefined) {
    throw new Error("Expected a condition");
  }
  const db = drizzle(env.DB);
  const recorded = await recordEventIf(
    env,
    connectionEvent(person, action, undefined, { ...detail, outcome: "ok" }),
    {
      from: connectorVersions,
      where: withdrawable,
      // Read before the writes.
      counted: {
        version: sql`${connectorVersions.id}`,
        was: sql`${connectorVersions.status}`,
        wasLive: sql`json(CASE WHEN ${connectorVersions.id} IS ${liveVersionOf(id)} THEN 'true' ELSE 'false' END)`,
      },
    },
    [
      // The pointer first: a live version is an approved one (0055's
      // triggers).
      db
        .update(clientConnectors)
        .set({ liveVersion: null })
        .where(
          and(
            eq(clientConnectors.id, id),
            sql`${clientConnectors.liveVersion} = (SELECT ${connectorVersions.id} FROM ${connectorVersions} WHERE ${withdrawable})`
          )
        ),
      db
        .update(connectorVersions)
        .set({ status: "withdrawn" })
        .where(withdrawable),
    ]
  );
  if (recorded) {
    return;
  }
  const [row] = await db
    .select({
      status: connectorVersions.status,
      createdBy: connectorVersions.createdBy,
    })
    .from(connectorVersions)
    .where(
      and(
        eq(connectorVersions.connector, id),
        eq(connectorVersions.number, number)
      )
    );
  // Not theirs to withdraw, whatever its status now.
  if (
    row !== undefined &&
    !admin &&
    (row.createdBy !== person.userId || row.status === "approved")
  ) {
    await refuse(
      env,
      person,
      action,
      detail,
      roleErrors.create("role.forbidden")
    );
  }
  if (row?.status !== "withdrawn") {
    await refuse(
      env,
      person,
      action,
      detail,
      connectionErrors.create("connection.connector_version_stale")
    );
  }
};
