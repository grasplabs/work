import { importsAsItRuns } from "@grasp-os/compiler/connector-imports";
import { connectorManifestSchema } from "@grasp-os/runtime/connector";
import type { ConnectorManifest } from "@grasp-os/runtime/connector";
import type { AuditDetailValue } from "@grasp-os/shared/audit";
import {
  approveConnectorVersionSchema,
  checkConnectorDraftSchema,
  clientConnectorVersionsSchema,
  connectionErrors,
  connectorCodeMaxLength,
  proposeConnectorVersionSchema,
  toolClassOf,
  withdrawConnectorVersionSchema,
} from "@grasp-os/shared/connect";
import type {
  CheckedConnectorDraft,
  ClientConnectorVersions,
  ConnectionPerson,
  ConnectorVersionManifest,
  ProposedConnectorVersion,
} from "@grasp-os/shared/connect";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { issuesOf } from "@grasp-os/shared/errors";
import { log } from "@grasp-os/shared/log";
import { canBuild, isAdmin, roleErrors } from "@grasp-os/shared/roles";
import {
  and,
  desc,
  eq,
  getTableColumns,
  inArray,
  isNotNull,
  sql,
} from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { SQLiteTable } from "drizzle-orm/sqlite-core";
import { z } from "zod";

import { oneRow, recordEventIf } from "./audit.ts";
import { auditRefusal, connectionEvent } from "./connection-audit.ts";
import { manifestIn, releaseNamed } from "./connector-isolate.ts";
import {
  clientConnectors,
  connections,
  connectionToolChoices,
  connectorVersions,
} from "./db/schema.ts";

// A client's connectors (GRA-1378, GRA-2455): connector code a client's
// builders write in Grasp, which core builds and proposes here as a
// version, numbered per connector, and which runs only once an admin
// approves it. This keeps the versions and their approval, and finds a
// connector's live version for connect to run (`liveClientConnector`),
// as it runs a release's connector (connector-lookup.ts, connectors.ts).
//
// Threat model, and what holds each:
// - Approved code swapped under its approval: a version never changes
//   once written, is never replaced by a second row of its ID or its
//   number, is written only as proposed and, a client's, never deleted
//   (migration 0056's triggers); its hash is connect's own, never core's,
//   and its ID carries the hash's first digits.
// - Code that changed between the admin reading it and approving: an
//   approval names the version's number and its code's full hash, and
//   approves only a version that still has both.
// - A connector that changed between a person reading it and acting (a
//   version withdrawn or another approved since, an act replayed, or the
//   same state reached again by other acts): every approval and
//   withdrawal names the connector's revision its page showed and is made
//   only at that revision, which each of them moves on by one.
// - A live pointer to anything but an approved version of its own
//   connector, or one moved without an act: the pointer moves only by an
//   approval or a withdrawal, in its transaction, and 0056's triggers
//   refuse any other.
// - A proposal posing as another connector, a suite's provider or a
//   built-in: its ID is `cc_` and 32 hex digits, which no other
//   connector's name or provider takes, and its manifest, read from its
//   code here, must be named and provided by that ID. Its title, which is
//   what people see it as, may not be the name or ID of anything else the
//   catalogue lists as it is checked or proposed (`titleTaken`), so it
//   can't pass for an app it isn't while its key goes elsewhere; Composio's
//   toolkits are among those only while Composio answers.
// - Its key sent anywhere but where an admin approved it: it signs in
//   with an API key alone, so its account lookup is its one sign-in
//   endpoint; that lookup is on a host its key goes to, and those hosts
//   are among its hosts (the manifest's schema), all in the manifest kept
//   with the version, which is what an admin approves and the only one
//   its egress goes by.
// - Its account lookup vouching for whose account a key is: a lookup that
//   names an email address is refused, as connect would take that address
//   as proof that a personal connection is its owner's (oauth.ts
//   `isOwnAccount`) and as the account's address where a reader list goes
//   by one. A client's builder chooses what that lookup answers.
// - A manifest that answers differently when read again: it is read once
//   per version, in an isolate that reaches nothing, and what is kept is
//   the only one an approval, the connector's tools and its egress ever
//   go by.
// - A check of a draft that disagrees with proposing it: both go by the
//   one function (`draftManifestOrIssues`); a check stores and audits
//   nothing, so it is no way to write a version or flood the log.
// - A version's page showing its code, or anything secret: its read gives
//   what the version declares and its code's hash, never its code; a
//   manifest holds no credential (the manifest's schema).
// - Two proposals at once: the number is taken in the insert itself, one
//   above the connector's highest, behind a unique index.
// - An act retried after its answer was lost: answered as done, with no
//   second event, only when its outcome holds and at most one act
//   happened since its page (`isRetry`).
// - Code that imports as it runs, or is larger than a D1 row holds:
//   refused before it is loaded.
// - On plain workerd the Worker Loader enforces no CPU limit, so code read
//   there could stall connect (GRA-2352): refused unless the deployment
//   runs on Cloudflare, and none of it is run there either.
//
// Running a live version, as a release's connector runs
// (connector-lookup.ts, connectors.ts, egress.ts):
// - A version not approved, or withdrawn, asked to run: only the live
//   version runs, read with its connector in one statement, and only while
//   it is approved; with none, its connections' calls and sign-ins find
//   no connector, and nothing falls back to an older version.
// - Approved code swapped under its approval, past the triggers: its code
//   is hashed again as it is read, and runs only while that hash is the
//   one it was proposed and approved with, under its version's ID.
// - A stored manifest a later release no longer takes: held to the
//   manifest's schema and v1's rules again as it is read, as a release's
//   connectors are as connect loads them; one that fails doesn't run.
// - Code that reaches what it doesn't declare, reads another connection's
//   credential or connect's env, or keeps state from one call for the
//   next: run as a release's connector is, in a fresh isolate per call
//   with an empty env and the same limits, its egress held to the routes
//   its kept manifest declares and given only that call's connection's
//   credential, on a connection to it alone (connectors.ts
//   `nativeAction`, `nativeServer`).
// - A call of unknown outcome recovered by other code: a version's ID is
//   its build, which only the build that claimed a call recovers (call.ts).
// - Its key sent to a system inside the company's network: a connection to
//   a client's connector is refused the company network as it is made
//   (oauth.ts `keyCompanyNetwork`).
// - Its account lookup taken as proof of a person's own account: it is
//   connected for the organization alone (`clientProviderOf`'s
//   `sharedOnly`), a person's own connection refused before its key is
//   sent anywhere, and that refusal audited.
// - A key one version's lookup took kept for another version, or for
//   none: the connection is written only while the version whose sign-in
//   checked it is still live, in the same statement (oauth.ts
//   `flowStands`), and its event names that version.
// - A tool choice outliving the version whose tool it chose: approving a
//   version clears its connections' choices of tools it doesn't declare,
//   in the approval's transaction (`choicesNotIn`), and a choice made with
//   one version's tools is written only at the connector's revision they
//   were read at (tool-choices.ts `toolsAsRead`). A withdrawal keeps the
//   choices, so that approving again loses none (`withdrawConnectorVersion`).
// - A list of many held actions reading a version's code, up to a MiB,
//   once a row: what runs none of the code reads the manifest alone
//   (`liveClientManifest`), each connector once a list (connector-lookup.ts
//   `manifestsFor`); only a call reads and hashes the code it runs.
// - A call weighed after it ran by a version that is no longer live: what
//   its vendor's refusal means is read from the tool the call found
//   (call.ts `refusedForRights`), and what a write's outcome is from what
//   went out and what its vendor answered, not from what its code said
//   (connectors.ts `takenAsSaid`).
// - A call an auditor can't tie to the code that ran it: each call's
//   audit event names the version that ran it, the claiming one for a
//   repeat or a recovery, and why a version kept wasn't run (index.ts
//   `versionAudited`).

/**
 * Most bytes of a version's manifest as kept: with its code (at most
 * `connectorCodeMaxLength`), a row stays within D1's 2 MB.
 */
const manifestMaxBytes = 512 * 1024;

const encoder = new TextEncoder();

/**
 * Whether client connectors can run here: only where the runtime enforces
 * a connector isolate's limits, which is Cloudflare. The deployer sets
 * `RUNTIME_PROFILE` on every client's connect; unset (local dev, tests,
 * an install that names no runtime) is not Cloudflare, as `workerd` isn't
 * (GRA-2352): this fails closed.
 */
export const clientConnectorsRun = (env: Env): boolean =>
  env.RUNTIME_PROFILE === "cloudflare";

/**
 * What a proposal can be refused for, each as an issue (`issuesOf`'s
 * `path: message`) that says what to change. None repeats anything of the
 * code or its manifest.
 */
const issues = {
  codeTooLarge: `code: The connector's built code is over ${connectorCodeMaxLength / 1024 / 1024} MiB. Make it smaller, for instance with fewer or shorter tools.`,
  codeUnreadable:
    "code: The connector's built code can't be read as a JavaScript module. Build it again.",
  codeImports:
    "code: The connector's code loads a module as it runs. Bundle what it needs into its code instead.",
  noManifest:
    "manifest: The connector's code didn't answer with its manifest. Define it with defineConnector from @grasp-os/sdk/connector.",
  manifestTooLarge: `manifest: The connector's manifest is over ${manifestMaxBytes / 1024} KiB. Describe its tools more briefly, or give it fewer.`,
  notNamedById:
    "manifest.name: The connector must be named, and provided, by its own ID, and by no other connector's.",
  signInNotKey:
    "manifest.signIn: A connector built in Grasp signs in with an API key for now.",
  mcp: "manifest.mcp: A connector built in Grasp can't serve its vendor's MCP server yet.",
  catalog:
    "manifest.catalog: A connector built in Grasp has no catalog entry: leave it out.",
  syncs: "manifest.syncs: A connector built in Grasp can't sync yet.",
  events: "manifest.events: A connector built in Grasp can't take events yet.",
  accountEmail:
    "manifest.signIn.account.email: A connector built in Grasp can't read the account's email address: Grasp doesn't go by an address its lookup answers. Leave it out.",
  hashClash:
    "code: Another version's code shares this code's ID. Change the code slightly and propose it again.",
  titleTaken:
    "manifest.title: Another app in the catalogue already has this name. Give the connector a name of its own.",
} as const;

/** An entry of the catalogue, as a connector's title is compared with it. */
export interface ListedName {
  id: string;
  name: string;
}

/** `text` as names are compared: without the space around it, in any case. */
const comparable = (text: string): string => text.trim().toLowerCase();

/**
 * Whether `title`, connector `id`'s, is the name or the ID of an entry of
 * `listed` other than that connector itself.
 */
const titleTaken = (
  title: string,
  id: string,
  listed: readonly ListedName[]
): boolean => {
  const asCompared = comparable(title);
  return listed.some(
    (entry) =>
      entry.id !== id &&
      (comparable(entry.name) === asCompared ||
        comparable(entry.id) === asCompared)
  );
};

/**
 * The issues of `manifest` with v1's rules for a client's connector `id`:
 * named and provided by its ID, signing in with an API key whose account
 * lookup names no email address, and with no MCP server, syncs or events
 * of its own. Its key's sign-in rules out an OAuth sign-in's reader of the
 * account's addresses (the manifest's schema); the company network is a
 * connection's, refused to a client's connector as it is connected
 * (oauth.ts `keyCompanyNetwork`). OAuth, logins, syncs and events come later
 * (GRA-1378). None when it keeps them.
 */
const rulesBroken = (manifest: ConnectorManifest, id: string): string[] =>
  [
    (manifest.name !== id || manifest.provider !== id) && issues.notNamedById,
    manifest.signIn?.kind !== "api_key" && issues.signInNotKey,
    manifest.signIn?.kind === "api_key" &&
      manifest.signIn.account.email !== undefined &&
      issues.accountEmail,
    manifest.mcp !== undefined && issues.mcp,
    manifest.catalog !== undefined && issues.catalog,
    Object.keys(manifest.syncs ?? {}).length > 0 && issues.syncs,
    Object.keys(manifest.events ?? {}).length > 0 && issues.events,
  ].filter((issue) => issue !== false);

/** What's wrong with `code` before it is loaded: none when nothing. */
const codeIssues = (code: string): string[] => {
  if (encoder.encode(code).byteLength > connectorCodeMaxLength) {
    return [issues.codeTooLarge];
  }
  try {
    return importsAsItRuns(code) ? [issues.codeImports] : [];
  } catch {
    return [issues.codeUnreadable];
  }
};

/**
 * What's wrong with the manifest `code` answered for connector `id`, or
 * the manifest as kept when nothing is.
 */
const manifestOrIssues = (
  answered: unknown,
  id: string
): { manifest: ConnectorManifest } | { issues: string[] } => {
  if (answered === undefined) {
    return { issues: [issues.noManifest] };
  }
  const read = connectorManifestSchema.safeParse(answered);
  if (!read.success) {
    return { issues: issuesOf(read.error, "manifest") };
  }
  const broken = rulesBroken(read.data, id);
  if (broken.length > 0) {
    return { issues: broken };
  }
  if (encoder.encode(JSON.stringify(read.data)).byteLength > manifestMaxBytes) {
    return { issues: [issues.manifestTooLarge] };
  }
  return { manifest: read.data };
};

/**
 * The manifest client connector `id`'s built `code` answers, held to the
 * schema and v1's rules, or the issues that keep it from being proposed:
 * what proposing goes by, and what a check of a draft answers, so the two
 * never disagree, and what a replay of a draft is refused for
 * (draft-replay.ts). The code is checked before it runs at all, then read
 * in an isolate that reaches nothing; its title, against what `listed`
 * gives, the catalogue's entries now (index.ts passes them in, as the
 * catalogue lists this module's connectors).
 */
export const draftManifestOrIssues = async (
  env: Env,
  id: string,
  code: string,
  listed: () => Promise<readonly ListedName[]>
): Promise<{ manifest: ConnectorManifest } | { issues: string[] }> => {
  const inCode = codeIssues(code);
  if (inCode.length > 0) {
    return { issues: inCode };
  }
  const read = manifestOrIssues(await manifestIn(env.LOADER, code), id);
  const title = "manifest" in read ? read.manifest.title : undefined;
  return title !== undefined && titleTaken(title, id, await listed())
    ? { issues: [issues.titleTaken] }
    : read;
};

/**
 * Judges client connector draft `request` names as proposing it would
 * (`draftManifestOrIssues`), for a builder or an admin: the issues a
 * proposal of it would be refused for, none when it would be kept, but
 * for a hash shared with another version's code, which only a kept
 * version can clash with. Stores nothing and records nothing; a refusal
 * of the person or the deployment is thrown as proposing's is. `listed`
 * gives the catalogue's entries its title is held against.
 */
export const checkConnectorDraft = async (
  env: Env,
  request: unknown,
  listed: () => Promise<readonly ListedName[]>
): Promise<CheckedConnectorDraft> => {
  const { person, id, code } = connectionErrors.parse(
    "connection.invalid",
    checkConnectorDraftSchema,
    request
  );
  if (!canBuild(person.role)) {
    throw roleErrors.create("role.forbidden");
  }
  if (!clientConnectorsRun(env)) {
    throw connectionErrors.create("connection.client_connectors_unavailable");
  }
  const read = await draftManifestOrIssues(env, id, code, listed);
  return { issues: "issues" in read ? read.issues : [] };
};

/** What a client's version records it was built from (its provenance). */
const clientProvenanceSchema = z.object({
  from: z.literal("client"),
  compiler: z.string(),
  draftRevision: z.int(),
  sourceTreeSha256: z.string(),
});

/**
 * A version's manifest as kept, parsed: none for text that isn't JSON,
 * which `manifestOrIssues` refuses, as it refuses a manifest v1 no longer
 * allows, rather than throw for every reader.
 */
const keptManifest = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

/**
 * What `manifest`, kept with a version of connector `id`, declares, as its
 * page shows it; null for one this release no longer reads, which doesn't
 * run (`liveClientConnector`).
 */
const declaredBy = (
  manifest: unknown,
  id: string
): ConnectorVersionManifest | null => {
  const read = manifestOrIssues(manifest, id);
  if ("issues" in read) {
    return null;
  }
  const { title, hosts, credentialHosts, actions } = read.manifest;
  return {
    title: title ?? null,
    hosts: [...hosts],
    credentialHosts: [...credentialHosts],
    tools: Object.entries(actions).map(([name, action]) => ({
      name,
      class: toolClassOf(action),
    })),
  };
};

/**
 * Client connector `id`'s versions, newest first, its live one and its
 * revision, read as one state, for a builder or an admin
 * (`ConnectApi.clientConnectorVersions`): what each declares and its
 * code's hash, never its code.
 */
export const clientConnectorVersions = async (
  env: Env,
  request: unknown
): Promise<ClientConnectorVersions> => {
  const { person, id } = connectionErrors.parse(
    "connection.invalid",
    clientConnectorVersionsSchema,
    request
  );
  if (!canBuild(person.role)) {
    throw roleErrors.create("role.forbidden");
  }
  const db = drizzle(env.DB);
  // One batch, one transaction: the pointer and the versions as one state.
  const [[connector], rows] = await db.batch([
    db
      .select({
        liveVersion: clientConnectors.liveVersion,
        revision: clientConnectors.revision,
      })
      .from(clientConnectors)
      .where(eq(clientConnectors.id, id)),
    db
      .select({
        id: connectorVersions.id,
        number: connectorVersions.number,
        status: connectorVersions.status,
        codeSha256: connectorVersions.codeSha256,
        // As kept, parsed below (`keptManifest`).
        manifest: sql<string>`${connectorVersions.manifest}`,
        provenance: connectorVersions.provenance,
        approvedBy: connectorVersions.approvedBy,
        approvedAt: connectorVersions.approvedAt,
        createdBy: connectorVersions.createdBy,
        createdAt: connectorVersions.createdAt,
      })
      .from(connectorVersions)
      .where(
        and(
          eq(connectorVersions.connector, id),
          isNotNull(connectorVersions.number)
        )
      )
      .orderBy(desc(connectorVersions.number)),
  ]);
  const versions = rows.map((row) => {
    if (row.number === null || row.status === null || row.codeSha256 === null) {
      throw new Error("Expected a client version");
    }
    // What this release no longer reads is shown as unknown, as a manifest
    // is (`declaredBy`): one version kept by another release doesn't keep
    // the rest from being read.
    const provenance = clientProvenanceSchema.safeParse(row.provenance);
    const { draftRevision, sourceTreeSha256 } = provenance.success
      ? provenance.data
      : { draftRevision: null, sourceTreeSha256: null };
    return {
      id: row.id,
      number: row.number,
      status: row.status,
      proposedBy: row.createdBy,
      proposedAt: row.createdAt.toISOString(),
      approvedBy: row.approvedBy,
      approvedAt: row.approvedAt?.toISOString() ?? null,
      codeSha256: row.codeSha256,
      draftRevision,
      sourceTreeSha256,
      manifest: declaredBy(keptManifest(row.manifest), id),
    };
  });
  return {
    liveNumber:
      versions.find(({ id: version }) => version === connector?.liveVersion)
        ?.number ?? null,
    revision: connector?.revision ?? 0,
    versions,
  };
};

/**
 * Every client connector's live manifest, by the same join as
 * `liveClientConnector` (its pointer, to a version of its own still
 * approved), in one statement over all of them that never reads a
 * version's code: what the catalogue lists (catalog.ts), on every read of
 * it. One whose kept manifest this release no longer reads, or that isn't
 * JSON, isn't listed. Its code's hash isn't checked here, and nothing is
 * lost by that: a version whose kept code changed is still listed, and
 * refused by every call, which checks it (`liveClientConnector`).
 */
export const liveClientManifests = async (
  env: Env
): Promise<{ id: string; manifest: ConnectorManifest }[]> => {
  if (!clientConnectorsRun(env)) {
    return [];
  }
  const rows = await drizzle(env.DB)
    .select({
      id: clientConnectors.id,
      // As kept, parsed below (`keptManifest`).
      manifest: sql<string>`${connectorVersions.manifest}`,
    })
    .from(clientConnectors)
    .innerJoin(
      connectorVersions,
      and(
        eq(connectorVersions.id, clientConnectors.liveVersion),
        eq(connectorVersions.connector, clientConnectors.id),
        eq(connectorVersions.status, "approved")
      )
    );
  return rows.flatMap(({ id, manifest }) => {
    const read = manifestOrIssues(keptManifest(manifest), id);
    return "issues" in read ? [] : [{ id, manifest: read.manifest }];
  });
};

/**
 * Why a client connector's live version, as read, isn't run: its code's
 * hash isn't its version's (`code_changed`), or its manifest no longer
 * keeps v1's rules (`manifest_refused`).
 */
export type VersionRefusal = "code_changed" | "manifest_refused";

/** A client connector's live version that isn't run, and why. */
export interface RefusedVersion {
  refused: VersionRefusal;
  version: string;
}

/**
 * The version a client connector's pointer names, joined only while it is
 * an approved version of that connector: the live one, read with its
 * connector in one statement.
 */
const liveJoin = and(
  eq(connectorVersions.id, clientConnectors.liveVersion),
  eq(connectorVersions.connector, clientConnectors.id),
  eq(connectorVersions.status, "approved")
);

/**
 * The kept manifest `text` of connector `id`'s live version `version`,
 * held to the schema and v1's rules again; refused as `manifest_refused`,
 * logged naming the version alone, when it isn't JSON or no longer keeps
 * them.
 */
const keptManifestOf = (
  id: string,
  version: string,
  text: string
): { manifest: ConnectorManifest } | RefusedVersion => {
  const read = manifestOrIssues(keptManifest(text), id);
  if ("issues" in read) {
    log.error("client_connector.manifest_refused", { version });
    return { refused: "manifest_refused", version };
  }
  return read;
};

/**
 * Connector `id`'s live version, as connect runs it: its kept manifest
 * and code, and its ID as its build. None while it has no live version,
 * or where client connectors don't run (`clientConnectorsRun`). Refused
 * when what is kept isn't what was approved (`VersionRefusal`), logged
 * as an error naming the version alone, and audited by the call it
 * refuses (call.ts). Only a call reads it, to run the code: everything
 * else reads the manifest alone (`liveClientManifest`).
 */
export const liveClientConnector = async (
  env: Env,
  id: string
): Promise<
  | { manifest: ConnectorManifest; code: string; release: string }
  | RefusedVersion
  | undefined
> => {
  if (!clientConnectorsRun(env)) {
    return undefined;
  }
  const live = await drizzle(env.DB)
    .select({
      version: connectorVersions.id,
      code: connectorVersions.code,
      // As kept, parsed below: text that isn't JSON is refused, not thrown.
      manifest: sql<string>`${connectorVersions.manifest}`,
      codeSha256: connectorVersions.codeSha256,
    })
    .from(clientConnectors)
    .innerJoin(connectorVersions, liveJoin)
    .where(eq(clientConnectors.id, id))
    .get();
  if (live === undefined) {
    return undefined;
  }
  const codeSha256 = await sha256Hex(live.code);
  if (
    codeSha256 !== live.codeSha256 ||
    releaseNamed(id, codeSha256) !== live.version
  ) {
    log.error("client_connector.code_changed", { version: live.version });
    return { refused: "code_changed", version: live.version };
  }
  const read = keptManifestOf(id, live.version, live.manifest);
  return "refused" in read
    ? read
    : { manifest: read.manifest, code: live.code, release: live.version };
};

/**
 * Connector `id`'s live version as what runs none of its code reads it
 * (a held action's description, a contract, its tools to choose, its
 * provider): its kept manifest, its ID, and the connector's revision,
 * which moves with every change of what is live, all in one statement.
 * Its code, up to a MiB, is neither read nor hashed: a list of many
 * actions reads a version as often as it shows one, and only what runs
 * the code needs it to be the code approved (`liveClientConnector`).
 * The manifest is the one kept with the approved version, which 0056's
 * triggers keep from changing, and is held to the schema and v1's rules
 * again. None, or refused, as `liveClientConnector` says.
 */
export const liveClientManifest = async (
  env: Env,
  id: string
): Promise<
  | { manifest: ConnectorManifest; release: string; revision: number }
  | RefusedVersion
  | undefined
> => {
  if (!clientConnectorsRun(env)) {
    return undefined;
  }
  const live = await drizzle(env.DB)
    .select({
      version: connectorVersions.id,
      revision: clientConnectors.revision,
      manifest: sql<string>`${connectorVersions.manifest}`,
    })
    .from(clientConnectors)
    .innerJoin(connectorVersions, liveJoin)
    .where(eq(clientConnectors.id, id))
    .get();
  if (live === undefined) {
    return undefined;
  }
  const read = keptManifestOf(id, live.version, live.manifest);
  return "refused" in read
    ? read
    : {
        manifest: read.manifest,
        release: live.version,
        revision: live.revision,
      };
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
 * A row's values by column, as the select of an `INSERT … SELECT` into
 * `table`: drizzle names the table's columns in their order, so the values
 * follow that order, each taken by its column's name, and every column
 * has one.
 */
const inColumnOrder = <Table extends SQLiteTable>(
  table: Table,
  values: Record<keyof Table["$inferInsert"], SQL>
): SQL => {
  const byColumn = new Map<string, SQL>(Object.entries(values));
  return sql.join(
    Object.keys(getTableColumns(table)).map((column) => {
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

/** The number of connector `id`'s live version, as a value: null for none. */
const liveNumberOf = (id: string): SQL =>
  sql`(SELECT ${connectorVersions.number} FROM ${clientConnectors} JOIN ${connectorVersions} ON ${connectorVersions.id} = ${clientConnectors.liveVersion} WHERE ${clientConnectors.id} = ${id})`;

/** Connector `id`'s live version, as a value: null while it has none. */
const liveVersionOf = (id: string): SQL =>
  sql`(SELECT ${clientConnectors.liveVersion} FROM ${clientConnectors} WHERE ${clientConnectors.id} = ${id})`;

/**
 * The choices of tools on connector `id`'s connections that its version
 * `version` doesn't declare, as SQL (tool-choices.ts): what approving it
 * clears, so a tool a version dropped never comes back with a later
 * version's tool of its name already chosen.
 */
const choicesNotIn = (id: string, version: string): SQL =>
  sql`${connectionToolChoices.connectionId} IN (SELECT ${connections.id} FROM ${connections} WHERE ${connections.serverKind} = 'native' AND ${connections.server} = ${id}) AND ${connectionToolChoices.tool} NOT IN (SELECT "action"."key" FROM ${connectorVersions}, json_each(${connectorVersions.manifest}, '$.actions') AS "action" WHERE ${connectorVersions.id} = ${version})`;

/** Whether connector `id` is at revision `revision`. */
const isAtRevision = (id: string, revision: number): SQL =>
  sql`(SELECT ${clientConnectors.revision} FROM ${clientConnectors} WHERE ${clientConnectors.id} = ${id}) = ${revision}`;

/**
 * What an act records it was made from, read before its writes: the
 * version's status (`was`), and the number of the live version (`live`,
 * null for none).
 */
const madeFrom = (id: string): Record<string, SQL> => ({
  was: sql`${connectorVersions.status}`,
  live: liveNumberOf(id),
});

/**
 * Whether an act from a page at revision `revision`, not made now, was
 * made already: its outcome holds (`outcomeHolds`), read in the same
 * statement as the connector's revision now (`now`), and at most one act
 * happened since the page. With none since, the act changed nothing, from
 * a state that already had its outcome. With one since, that one gave it
 * its outcome, so it was this act or one exactly like it: an approval
 * sets the live version, and a withdrawal clears it and touches no other
 * version's status, so an act on another version leaves this act's
 * outcome as the page showed it, where it held already. Two or more since:
 * the act is stale.
 */
const isRetry = (
  now: number | undefined,
  revision: number,
  outcomeHolds: boolean
): boolean =>
  now !== undefined &&
  outcomeHolds &&
  (now === revision || now === revision + 1);

/**
 * Keeps a version of client connector `id` that a builder or an admin
 * proposes: core built `code` from its draft, at the draft's revision and
 * source tree its provenance records. Connect checks the person first,
 * then the code as a check of the draft does (`draftManifestOrIssues`:
 * before it loads it, no import as it runs and within a D1 row; then its
 * manifest, read in an isolate that reaches nothing, held to v1's rules,
 * and its title against what `listed` gives, the catalogue's entries),
 * refusing each problem with an issue that says what to change. Its hash
 * is computed here. The connector is written with its first version, and
 * the version as proposed, numbered one above its connector's highest in
 * the same statement, with its event. The version, its number, its hash
 * and its status.
 *
 * One rule for the same code proposed again: each version has one
 * proposer. The same person gets that version back, whatever it is now
 * (a retry after a lost answer, or the same build again), with no second
 * event, and the draft revision and source tree its first proposal
 * named. Anyone else is refused (`connection.connector_version_exists`,
 * with its number): that version is there to approve, and the proposer
 * alone may take it back.
 */
export const proposeConnectorVersion = async (
  env: Env,
  request: unknown,
  listed: () => Promise<readonly ListedName[]>
): Promise<ProposedConnectorVersion> => {
  const { person, id, code, compiler, draftRevision, sourceTreeSha256 } =
    connectionErrors.parse(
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
  const invalid = async (found: string[]): Promise<never> =>
    await refuse(
      env,
      person,
      action,
      detail,
      connectionErrors.create("connection.invalid", { issues: found })
    );
  const read = await draftManifestOrIssues(env, id, code, listed);
  if ("issues" in read) {
    return await invalid(read.issues);
  }
  const codeSha256 = await sha256Hex(code);
  const version = releaseNamed(id, codeSha256);
  const db = drizzle(env.DB);
  const isNew = sql`NOT EXISTS (SELECT 1 FROM ${connectorVersions} WHERE ${connectorVersions.id} = ${version})`;
  const recorded = await recordEventIf(
    env,
    connectionEvent(person, action, undefined, {
      ...detail,
      version,
      codeSha256,
      compiler,
      draftRevision,
      sourceTreeSha256,
      outcome: "ok",
    }),
    // Counted before the insert, in its transaction: the number it takes.
    { from: oneRow, where: isNew, counted: { number: nextNumberOf(id) } },
    [
      // Written once (0056's triggers refuse a second row of its ID, even
      // one that would be ignored): only with a new version, and only when
      // it isn't there yet.
      db.insert(clientConnectors).select(
        sql`SELECT ${inColumnOrder(clientConnectors, {
          id: sql`${id}`,
          liveVersion: sql`NULL`,
          revision: sql`0`,
        })} WHERE ${isNew} AND NOT EXISTS (SELECT 1 FROM ${clientConnectors} WHERE ${clientConnectors.id} = ${id})`
      ),
      db.insert(connectorVersions).select(
        sql`SELECT ${inColumnOrder(connectorVersions, {
          id: sql`${version}`,
          connector: sql`${id}`,
          source: sql`NULL`,
          code: sql`${code}`,
          manifest: sql`${JSON.stringify(read.manifest)}`,
          provenance: sql`${JSON.stringify({
            from: "client",
            compiler,
            draftRevision,
            sourceTreeSha256,
          })}`,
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
  // A version's number, hash and proposer never change; its status does.
  const [kept] = await db
    .select({
      number: connectorVersions.number,
      status: connectorVersions.status,
      codeSha256: connectorVersions.codeSha256,
      createdBy: connectorVersions.createdBy,
    })
    .from(connectorVersions)
    .where(eq(connectorVersions.id, version));
  if (
    kept?.number === null ||
    kept?.number === undefined ||
    kept.status === null
  ) {
    throw new Error("Expected the proposed version to be kept");
  }
  // Another code whose hash starts with the same 16 digits: not this one.
  if (kept.codeSha256 !== codeSha256) {
    return await invalid([issues.hashClash]);
  }
  if (!recorded && kept.createdBy !== person.userId) {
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
  return {
    id: version,
    number: kept.number,
    codeSha256,
    status: kept.status,
  };
};

/**
 * Approves version `number` of client connector `id`, for an admin, and
 * makes it the connector's live version, all in one transaction with its
 * event: any version of the connector but the live one, proposed,
 * approved before (an older one, to go back to it) or withdrawn, while
 * its code is still the code whose full hash the admin was shown, and the
 * connector is still at the revision their page showed. The version live
 * before stays approved, superseded. Its connections' choices of tools
 * it doesn't declare are cleared in the same transaction (`choicesNotIn`),
 * and counted. Its event names who proposed it beside who approved it,
 * and what it was approved from (`madeFrom`).
 * The same approval retried after its answer was lost is done, with no
 * second event (`isRetry`).
 *
 * An admin may approve a version they proposed themselves: a company may
 * have one admin. To refuse it, add `ne(connectorVersions.createdBy,
 * person.userId)` to `approvable`; that one condition is the whole rule.
 */
export const approveConnectorVersion = async (
  env: Env,
  request: unknown
): Promise<void> => {
  const { person, id, number, codeSha256, revision } = connectionErrors.parse(
    "connection.invalid",
    approveConnectorVersionSchema,
    request
  );
  const action = "connector.version.approved";
  const detail = { connector: id, number, revision };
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
  const version = releaseNamed(id, codeSha256);
  const named = and(
    eq(connectorVersions.id, version),
    eq(connectorVersions.connector, id),
    eq(connectorVersions.number, number),
    eq(connectorVersions.codeSha256, codeSha256)
  );
  const approvable = and(
    named,
    sql`${connectorVersions.id} IS NOT ${liveVersionOf(id)}`,
    isAtRevision(id, revision)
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
      // Read before the writes: who proposed it, and what it was
      // approved from.
      counted: {
        proposedBy: sql`${connectorVersions.createdBy}`,
        ...madeFrom(id),
        choicesCleared: sql`SELECT count(*) FROM ${connectionToolChoices} WHERE ${choicesNotIn(id, version)}`,
      },
    },
    // Every write goes by whether the approval was recorded: the first
    // changes what `approvable` reads.
    (approved) => [
      // The status first: a live version is an approved one (0056's
      // triggers). Then the connector, by one revision.
      db
        .update(connectorVersions)
        .set({
          status: "approved",
          approvedBy: person.userId,
          approvedAt: new Date(),
        })
        .where(and(eq(connectorVersions.id, version), approved)),
      db
        .update(clientConnectors)
        .set({
          liveVersion: version,
          revision: sql`${clientConnectors.revision} + 1`,
        })
        .where(and(eq(clientConnectors.id, id), approved)),
      db
        .delete(connectionToolChoices)
        .where(and(choicesNotIn(id, version), approved)),
    ]
  );
  if (recorded) {
    return;
  }
  // One statement: the connector's revision and whether this version is
  // live, as one state.
  const [now] = await db
    .select({ revision: clientConnectors.revision })
    .from(clientConnectors)
    .innerJoin(
      connectorVersions,
      eq(connectorVersions.id, clientConnectors.liveVersion)
    )
    .where(and(eq(clientConnectors.id, id), named));
  if (!isRetry(now?.revision, revision, now !== undefined)) {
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
 * for whoever proposed it or an admin; an approved one, for an admin;
 * while the connector is at the revision the person's page showed.
 * Withdrawing the live version leaves the connector with none until an
 * admin approves one: nothing falls back to an older one, which may be
 * what was wrong.
 *
 * Its connections' tool choices are left as they are, on purpose: a
 * withdrawal is undone by approving a version again, and that should not
 * lose them. While none is live nothing runs and nothing can be chosen
 * (tool-choices.ts `toolsAsRead`). The version approved next clears the
 * choices of the tools it doesn't declare, as any approval does; a tool
 * it declares under a name the withdrawn version used keeps that tool's
 * choice, even when it is a different tool, as a tool that changes in
 * place under its name does. Such a choice never lets more through than
 * the tool now declares: a Read runs only while the tool only reads, and
 * a Write is held for its person (tool-choices.ts `asChosen`).
 *
 * All in one transaction with its event, which records
 * what it was withdrawn from (`madeFrom`). The same withdrawal retried
 * after its answer was lost is done, with no second event (`isRetry`).
 */
export const withdrawConnectorVersion = async (
  env: Env,
  request: unknown
): Promise<void> => {
  const { person, id, number, revision } = connectionErrors.parse(
    "connection.invalid",
    withdrawConnectorVersionSchema,
    request
  );
  const action = "connector.version.withdrawn";
  const detail = { connector: id, number, revision };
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
  const numbered = and(
    eq(connectorVersions.connector, id),
    eq(connectorVersions.number, number)
  );
  const withdrawable = and(
    numbered,
    isAtRevision(id, revision),
    admin
      ? inArray(connectorVersions.status, ["proposed", "approved"])
      : and(
          eq(connectorVersions.status, "proposed"),
          eq(connectorVersions.createdBy, person.userId)
        )
  );
  if (numbered === undefined || withdrawable === undefined) {
    throw new Error("Expected a condition");
  }
  const db = drizzle(env.DB);
  const versionId = sql`(SELECT ${connectorVersions.id} FROM ${connectorVersions} WHERE ${numbered})`;
  const recorded = await recordEventIf(
    env,
    connectionEvent(person, action, undefined, { ...detail, outcome: "ok" }),
    {
      from: connectorVersions,
      where: withdrawable,
      // Read before the writes.
      counted: { version: sql`${connectorVersions.id}`, ...madeFrom(id) },
    },
    // Both writes go by whether the withdrawal was recorded.
    (withdrawn) => [
      // The connector first, by one revision, its pointer cleared if it
      // is this version: a live version is an approved one (0056's
      // triggers). Then the status.
      db
        .update(clientConnectors)
        .set({
          liveVersion: sql`CASE WHEN ${clientConnectors.liveVersion} = ${versionId} THEN NULL ELSE ${clientConnectors.liveVersion} END`,
          revision: sql`${clientConnectors.revision} + 1`,
        })
        .where(and(eq(clientConnectors.id, id), withdrawn)),
      db
        .update(connectorVersions)
        .set({ status: "withdrawn" })
        .where(and(numbered, withdrawn)),
    ]
  );
  if (recorded) {
    return;
  }
  // One statement: the version and its connector's revision, as one state.
  const [row] = await db
    .select({
      status: connectorVersions.status,
      createdBy: connectorVersions.createdBy,
      revision: clientConnectors.revision,
    })
    .from(connectorVersions)
    .innerJoin(
      clientConnectors,
      eq(clientConnectors.id, connectorVersions.connector)
    )
    .where(numbered);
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
  if (!isRetry(row?.revision, revision, row?.status === "withdrawn")) {
    await refuse(
      env,
      person,
      action,
      detail,
      connectionErrors.create("connection.connector_version_stale")
    );
  }
};
