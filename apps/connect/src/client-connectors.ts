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
import { and, eq, inArray, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import { recordEventAfter, recordEventIf } from "./audit.ts";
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
//   once written (migration 0055's trigger refuses an update of its code,
//   manifest, hash or number), its hash is connect's own, never core's,
//   and its ID carries the hash's first digits.
// - Code that changed between the admin reading it and approving: an
//   approval names the version's number and its code's hash, and approves
//   only a version that still has both and is still proposed.
// - A proposal posing as another connector, a suite's provider or a
//   built-in: its ID is `cc_` and 32 hex digits, which no other
//   connector's name or provider takes, and its manifest, read from its
//   code here, must be named and provided by that ID.
// - A manifest that answers differently when read again: it is read once,
//   in an isolate that reaches nothing, and what is kept is the only one
//   an approval, the connector's tools and its egress ever go by.
// - Two proposals at once: the number is taken in the insert itself, one
//   above the connector's highest, behind a unique index.
// - Approving against withdrawing, or approving twice: each is one
//   compare-and-set over the version's status, in one transaction with
//   the live pointer and its audit event.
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

/** What the insert of a proposed version gives back: its number. */
const insertedNumbers = z.array(z.object({ number: z.int() }));

/**
 * Whether client connectors can run here: only where the runtime enforces
 * a connector isolate's limits, which is Cloudflare. The admin sets
 * `RUNTIME_PROFILE` on every client's connect; a deployment that doesn't
 * name Cloudflare is refused, as a plain workerd one is (GRA-2352).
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

/** Whether `error` is a second version of the same code of a connector. */
const isSameVersion = (error: unknown): boolean =>
  error instanceof Error &&
  [error.message, error.cause instanceof Error ? error.cause.message : ""].some(
    (message) =>
      message.includes("UNIQUE") && message.includes("connector_versions.id")
  );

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
 * Keeps a version of client connector `id` that a builder or an admin
 * proposes: core built `code` from its draft. Connect checks the person
 * first, then the code before it loads it (no import as it runs, within a
 * D1 row), then reads its manifest in an isolate that reaches nothing and
 * holds it to v1's rules (`keepsRules`). Its hash is computed here. The
 * connector is written with its first version, and the version as
 * proposed, numbered one above its connector's highest in the same
 * statement, with its event. The version, its number and its hash.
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
  const now = new Date();
  const db = drizzle(env.DB);
  try {
    const { recorded, written } = await recordEventAfter(
      env,
      [
        db
          .insert(clientConnectors)
          .values({ id, createdBy: person.userId, createdAt: now })
          .onConflictDoNothing(),
        db
          .insert(connectorVersions)
          .select(
            sql`SELECT ${version}, ${id}, NULL, ${code}, ${JSON.stringify(read.data)}, ${JSON.stringify({ from: "client", compiler })}, COALESCE(MAX(${connectorVersions.number}), 0) + 1, 'proposed', ${codeSha256}, NULL, NULL, ${person.userId}, ${now.getTime()} FROM ${connectorVersions} WHERE ${connectorVersions.connector} = ${id}`
          )
          .returning({ number: connectorVersions.number }),
      ],
      connectionEvent(person, action, undefined, {
        ...detail,
        version,
        compiler,
        outcome: "ok",
      }),
      {
        from: connectorVersions,
        where: eq(connectorVersions.id, version),
        counted: { number: sql`${connectorVersions.number}` },
      }
    );
    const [inserted] = insertedNumbers.parse(written[1]);
    if (!recorded || inserted === undefined) {
      throw new Error("Expected the proposed version to be kept");
    }
    return { id: version, number: inserted.number, codeSha256 };
  } catch (error) {
    if (isSameVersion(error)) {
      return await refuse(
        env,
        person,
        action,
        { ...detail, version },
        connectionErrors.create("connection.connector_version_exists")
      );
    }
    throw error;
  }
};

/** The number of connector `id`'s live version, or 0 while it has none. */
const liveNumberOf = (id: string): SQL =>
  sql`COALESCE((SELECT ${connectorVersions.number} FROM ${clientConnectors} JOIN ${connectorVersions} ON ${connectorVersions.id} = ${clientConnectors.liveVersion} WHERE ${clientConnectors.id} = ${id}), 0)`;

/** Connector `id`'s live version, as a value: null while it has none. */
const liveVersionOf = (id: string): SQL =>
  sql`(SELECT ${clientConnectors.liveVersion} FROM ${clientConnectors} WHERE ${clientConnectors.id} = ${id})`;

/**
 * Approves version `number` of client connector `id`, for an admin, and
 * makes it the connector's live version, all in one transaction with its
 * event: only while it is still proposed, its code still the code whose
 * hash the admin was shown, and newer than the live one (an older
 * proposal never replaces it; going back is a new version).
 * The version live before stays approved, superseded. Its event names
 * who proposed it beside who approved it.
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
  const approvable = and(
    eq(connectorVersions.id, version),
    eq(connectorVersions.connector, id),
    eq(connectorVersions.number, number),
    eq(connectorVersions.codeSha256, codeSha256),
    eq(connectorVersions.status, "proposed"),
    sql`${connectorVersions.number} > ${liveNumberOf(id)}`
  );
  if (approvable === undefined) {
    throw new Error("Expected a condition");
  }
  const db = drizzle(env.DB);
  const recorded = await recordEventIf(
    env,
    connectionEvent(person, action, undefined, {
      ...detail,
      version,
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
      // The pointer first, under the full condition; then the status, of
      // the version that is live now and still proposed: this one.
      db
        .update(clientConnectors)
        .set({ liveVersion: version })
        .where(
          and(
            eq(clientConnectors.id, id),
            sql`EXISTS (SELECT 1 FROM ${connectorVersions} WHERE ${approvable})`
          )
        ),
      db
        .update(connectorVersions)
        .set({
          status: "approved",
          approvedBy: person.userId,
          approvedAt: new Date(),
        })
        .where(
          and(
            eq(connectorVersions.id, version),
            eq(connectorVersions.status, "proposed"),
            sql`${connectorVersions.id} = ${liveVersionOf(id)}`
          )
        ),
    ]
  );
  if (!recorded) {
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
 * admin approves another: nothing falls back to an older one, which may
 * be what was wrong. All in one transaction with its event; the pointer
 * is cleared only while it is still this version, so an approval of a
 * newer one in between stands.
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
  const withdrawable = and(
    eq(connectorVersions.connector, id),
    eq(connectorVersions.number, number),
    isAdmin(person.role)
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
        wasLive: sql`${connectorVersions.id} IS ${liveVersionOf(id)}`,
      },
    },
    [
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
  if (!recorded) {
    await refuse(
      env,
      person,
      action,
      detail,
      connectionErrors.create("connection.connector_version_stale")
    );
  }
};
