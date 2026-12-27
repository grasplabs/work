import type { McpManifest } from "@grasp-os/runtime/connector";
import { connectErrors } from "@grasp-os/shared/connect";
import { connectionErrors } from "@grasp-os/shared/connections-api";
import {
  connectorSuggestionSchema,
  urlConnectorIdSchema,
} from "@grasp-os/shared/connectors";
import type {
  SuggestedServer,
  SuggestionState,
} from "@grasp-os/shared/connectors";
import type { CodedError } from "@grasp-os/shared/errors";
import { isAdmin, roleErrors } from "@grasp-os/shared/roles";
import { and, asc, eq, isNotNull, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { recordEventIf } from "../audit.ts";
import { connectors, connectorVersions } from "../db/schema.ts";
import { publicDomainOf } from "../logos/logo-domain.ts";
import { builtInAt, storedManifest } from "../mcp/server-providers.ts";
import { auditRefusal, connectionEvent } from "./connection-audit.ts";

// A server the company added by its URL (mcp/mcp-connectors.ts `addConnector`),
// suggested to Grasp's catalog (GRA-2641): opt-in only. Until an admin
// suggests it, nothing of a server added by hand leaves the deployment;
// once they do, its stored address, its name and when reach Grasp's admin
// through core's staff-only snapshot (core's staff/snapshot.ts), and
// nothing else. From its threat model:
//
// - Someone who isn't an admin suggests one: refused here, as core
//   refuses it first, before anything is read; each refusal recorded with
//   its reason.
// - A server inside the company's network, or at a host with no public
//   domain (an address, a private or metadata name, one under no public
//   suffix: `publicDomainOf`, the rule that also keeps such a host from
//   Logo.dev): refused, and left out again wherever a suggestion is read,
//   so none can reach Grasp. So is one a built-in of this release serves,
//   which the catalog has already.
// - A secret in its address: its address is only ever origin and path
//   (the manifest's `url` refuses credentials, a query and a fragment), but
//   a path or a host may still hold one, which nothing can tell apart. What
//   travels is the stored address exactly, which the admin is shown before
//   they suggest it, and nothing else of the connector: no credential, no
//   client, no tool, no call, no connection, nor who suggested it, which
//   only the company's audit log holds.
// - A hostile name or a look-alike address: both are what an admin typed,
//   untrusted wherever they are shown; the audit event names the host
//   alone, as adding it does, never the name.
// - Two admins at once, or toggling it on and off: the write is a
//   compare-and-set on how it stands, its event in the same transaction
//   and only when it changed, so each change is recorded once and asking
//   for how it stands already records nothing. Toggling sends nothing
//   anywhere: Grasp's admin reads how it stands when it reads the snapshot.
// - A suggestion outliving the connector: it is a column of the
//   connector's row, which removing the connector deletes.

/**
 * Why `address`, a connector's stored address with its manifest's server
 * `mcp`, may not be suggested to Grasp's catalog, if it may not.
 */
const refusalOf = (
  address: string,
  mcp: McpManifest
):
  | "connection.suggestion_refused"
  | "connection.suggestion_in_catalog"
  | undefined => {
  const url = URL.parse(address);
  if (
    // Only what its manifest's schema took as a server URL travels: origin
    // and path, never credentials, a query or a fragment, whatever wrote
    // the row.
    address !== mcp.url ||
    mcp.network === "company" ||
    url === null ||
    publicDomainOf(url) === undefined
  ) {
    return "connection.suggestion_refused";
  }
  return builtInAt(address) === undefined
    ? undefined
    : "connection.suggestion_in_catalog";
};

/** Whether the connector at `address` serving `mcp` may be suggested. */
export const isSuggestable = (address: string, mcp: McpManifest): boolean =>
  refusalOf(address, mcp) === undefined;

/** The connector made from a URL `id` names: its version, address and server. */
const urlConnector = async (env: Env, id: string) => {
  const row = await drizzle(env.DB)
    .select({
      version: connectorVersions.id,
      url: connectors.url,
      manifest: connectorVersions.manifest,
    })
    .from(connectors)
    .innerJoin(connectorVersions, eq(connectors.version, connectorVersions.id))
    .where(eq(connectors.id, id))
    .get();
  const mcp =
    row === undefined ? undefined : storedManifest(id, row.manifest)?.mcp;
  return row === undefined || mcp === undefined ? undefined : { ...row, mcp };
};

/**
 * How connector `id` stands now, while it is still at `version` and `url`:
 * none once it is gone or another.
 */
const stateOf = async (
  env: Env,
  id: string,
  { version, url }: { version: string; url: string }
): Promise<SuggestionState | undefined> => {
  const row = await drizzle(env.DB)
    .select({ suggestedAt: connectors.suggestedAt })
    .from(connectors)
    .where(
      and(
        eq(connectors.id, id),
        eq(connectors.version, version),
        eq(connectors.url, url)
      )
    )
    .get();
  return row && { suggestedAt: row.suggestedAt?.toISOString() ?? null };
};

/**
 * Suggests a connector made from a URL to Grasp's catalog, or withdraws
 * that, for an admin (`ConnectApi.setConnectorSuggested`). Withdrawing is
 * never refused but for the role: what may no longer be suggested is left
 * out where it is read anyway. How it stands now; refused as not found
 * when it was removed or changed between its check and its write.
 */
export const setConnectorSuggested = async (
  env: Env,
  request: unknown
): Promise<SuggestionState> => {
  const { person, connector, suggested } = connectionErrors.parse(
    "connection.invalid",
    connectorSuggestionSchema,
    request
  );
  const action = suggested
    ? "connector.suggested"
    : "connector.suggestion_withdrawn";
  const refuse = async (error: CodedError, host?: string): Promise<never> => {
    await auditRefusal(env, person, action, {
      connector,
      ...(host === undefined ? {} : { host }),
      outcome: "refused",
      reason: error.code,
    });
    throw error;
  };
  // Before anything is read.
  if (!isAdmin(person.role)) {
    return await refuse(roleErrors.create("role.forbidden"));
  }
  if (!urlConnectorIdSchema.safeParse(connector).success) {
    return await refuse(connectionErrors.create("connection.invalid"));
  }
  const held = await urlConnector(env, connector);
  if (held === undefined) {
    return await refuse(
      connectErrors.create("connect.catalog_entry_not_found")
    );
  }
  // Named in its events where its stored address parses: none otherwise.
  const host = URL.parse(held.url)?.host;
  const refusal = suggested ? refusalOf(held.url, held.mcp) : undefined;
  if (refusal !== undefined) {
    return await refuse(connectionErrors.create(refusal), host);
  }
  const db = drizzle(env.DB);
  // One condition guards the change and its event alike, in one
  // transaction: still the version and address just checked (its manifest
  // says where the server sits), and not yet as asked.
  const stands = sql`${connectors.id} = ${connector} AND ${connectors.version} = ${held.version} AND ${connectors.url} = ${held.url} AND ${connectors.suggestedAt} ${suggested ? sql`IS NULL` : sql`IS NOT NULL`}`;
  const at = new Date();
  const changed = await recordEventIf(
    env,
    connectionEvent(person, action, undefined, {
      connector,
      ...(host === undefined ? {} : { host }),
      outcome: "ok",
    }),
    { from: connectors, where: stands },
    [
      db
        .update(connectors)
        .set({ suggestedAt: suggested ? at : null })
        .where(stands),
    ]
  );
  if (changed) {
    return { suggestedAt: suggested ? at.toISOString() : null };
  }
  // As asked already, or removed or changed since it was checked: then
  // nothing was done, and the person is told so.
  const now = await stateOf(env, connector, held);
  return (
    now ??
    (await refuse(
      connectErrors.create("connect.catalog_entry_not_found"),
      host
    ))
  );
};

/**
 * The servers suggested to Grasp's catalog, oldest first
 * (`ConnectApi.suggestedServers`): checked again as they are read, so one
 * a release now serves through a built-in, or whose host no longer has a
 * public domain, is left out.
 */
export const suggestedServers = async (
  env: Env
): Promise<SuggestedServer[]> => {
  const rows = await drizzle(env.DB)
    .select({
      id: connectors.id,
      url: connectors.url,
      suggestedAt: connectors.suggestedAt,
      manifest: connectorVersions.manifest,
    })
    .from(connectors)
    .innerJoin(connectorVersions, eq(connectors.version, connectorVersions.id))
    .where(isNotNull(connectors.suggestedAt))
    .orderBy(asc(connectors.suggestedAt), asc(connectors.id));
  return rows.flatMap(({ id, url, suggestedAt, manifest }) => {
    const stored = storedManifest(id, manifest);
    if (
      suggestedAt === null ||
      stored?.mcp === undefined ||
      !isSuggestable(url, stored.mcp)
    ) {
      return [];
    }
    return [
      {
        name: stored.title ?? id,
        address: url,
        suggestedAt: suggestedAt.toISOString(),
      },
    ];
  });
};
