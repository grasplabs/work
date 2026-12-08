import { toolClassOf } from "@grasp-os/shared/connect";
import { sql } from "drizzle-orm";
import type { SQL, SQLWrapper } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";

import { connections, syncPicks } from "./db/schema.ts";
import { declaredSyncOf, declaredSyncTypes } from "./declared-events.ts";
import type { DeclaredEvent } from "./declared-events.ts";

// Where the Brain may read, as one rule in SQL (`brainMayRead`), checked
// in the statement of every step a Brain source's page takes: the
// sources connect wants for the Brain and the insert that starts one
// (events.ts `brainSourcesOf`, `reconcile`), each poll (`dueSources`),
// keeping what a read found (`keepRead`), core's take (`takeBrainPages`)
// and its content reads (declared-syncs.ts `readSyncContent`). So a place
// an admin unpicks, or a sync a release no longer declares as one the
// Brain reads there, stops at once, at every step, before the next sync's
// reconcile stops its source and drops its waiting pages (`stopSource`).
// What it allows, and why:
//
// - Only a release's sync of Brain items, on a native connection to the
//   connector that declares it, for its provider (declared-events.ts
//   `reportsDeclared`), and never one whose read reaches others: a source
//   reads every minute, unattended.
// - A connection's account is read only by its own person, as the native
//   syncs read (sync.ts `mayRead`): a sync of no places reads a personal
//   connection alone, the whole of it where its read action takes no
//   place, and where it takes one, only the account's own address
//   (`account_email`), the one place of it that is its person's (Google's
//   primary calendar, whose connector checks it is that on every read).
//   A shared connection's account is one person's mailbox or drive, never
//   the company's: on it only a sync of picked places reads, at a place
//   an admin has picked for it there, and a personal connection never
//   reads one.
// - Nothing else, failing closed: a sync of places the account lists
//   itself, which no sync of Brain items declares yet, would ask the
//   vendor for them, which nothing here does.

// Aliased, so a column the caller passes in (a source's, which may sit in
// a query that joins `connections` or `sync_picks` itself) is never read
// as the subquery's own.
const reporting = alias(connections, "brain_reporting");
const picked = alias(syncPicks, "brain_picked");

/** Where a source is, as SQL or values: its connection, type and place. */
export interface BrainAt {
  connectionId: SQLWrapper | string;
  type: SQLWrapper | string;
  resource: SQLWrapper | string;
}

/**
 * That connection `at.connectionId` is `scope` and reports `sync`, as SQL:
 * a native connection to its connector, for its provider.
 */
const reportedOn = (
  at: BrainAt,
  sync: DeclaredEvent,
  scope: "personal" | "shared",
  also: SQL = sql`1`
): SQL =>
  sql`EXISTS (SELECT 1 FROM ${connections} AS ${reporting}
    WHERE ${reporting.id} = ${at.connectionId}
      AND ${reporting.scope} = ${scope}
      AND ${reporting.serverKind} = 'native'
      AND ${reporting.server} = ${sync.connector.manifest.name}
      AND ${reporting.provider} = ${sync.connector.manifest.provider}
      AND ${also})`;

/** That the Brain may read `sync` (of type `type`) at `at` now, as SQL, or nowhere. */
const mayReadSync = (
  at: BrainAt,
  type: string,
  sync: DeclaredEvent
): SQL | undefined => {
  if (
    sync.declared.record !== "brainItem" ||
    toolClassOf(sync.action) === "reach-others"
  ) {
    return undefined;
  }
  const kind = sync.declared.places?.kind;
  if (kind === undefined) {
    // The account's own address is for Google's declared calendar alone,
    // whose read takes the person's address as its place. Once that sync
    // takes no place, this case goes, with the address candidate in
    // events.ts `brainCandidatesOf`, as a hard cut.
    return sql`(${at.type} = ${type} AND ${reportedOn(
      at,
      sync,
      "personal",
      sync.action.resource === null
        ? sql`${at.resource} = ''`
        : sql`${reporting.accountEmail} <> '' AND ${reporting.accountEmail} = ${at.resource}`
    )})`;
  }
  if (kind === "picked") {
    return sql`(${at.type} = ${type} AND ${reportedOn(at, sync, "shared")}
      AND EXISTS (SELECT 1 FROM ${syncPicks} AS ${picked}
        WHERE ${picked.connectionId} = ${at.connectionId}
          AND ${picked.feed} = ${sync.name}
          AND ${picked.place} = ${at.resource}))`;
  }
  return undefined;
};

/**
 * That the Brain may read a source at `at` now, as SQL (the rule above):
 * false for anywhere the rule doesn't name.
 */
export const brainMayRead = (at: BrainAt): SQL => {
  const allowed = declaredSyncTypes().flatMap((type) => {
    const sync = declaredSyncOf(type);
    const may = sync === undefined ? undefined : mayReadSync(at, type, sync);
    return may === undefined ? [] : [may];
  });
  return allowed.length === 0 ? sql`0` : sql`(${sql.join(allowed, sql` OR `)})`;
};
