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
//   connection alone, the whole of it, and only where its read action
//   takes no place, as the SDK has it (`builtSync`). A shared connection's account is one person's mailbox or drive, never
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
 * A sync the rule lets the Brain read, as the SQL below reads it: its
 * type; whether it reads picked places (1) or a personal connection's
 * whole account (0); the connector a connection must report it on, and
 * its provider; and its name, which an admin's picks name it by.
 */
type Readable = [
  type: string,
  picked: 0 | 1,
  server: string,
  provider: string,
  feed: string,
];

/** How the Brain may read `sync` (of type `type`), by the rule above, if at all. */
const readableOf = (
  type: string,
  sync: DeclaredEvent
): Readable | undefined => {
  if (
    sync.declared.record !== "brainItem" ||
    toolClassOf(sync.action) === "reach-others"
  ) {
    return undefined;
  }
  const kind = sync.declared.places?.kind;
  const { name: server, provider } = sync.connector.manifest;
  if (kind === undefined) {
    return sync.action.resource === null
      ? [type, 0, server, provider, sync.name]
      : undefined;
  }
  return kind === "picked" ? [type, 1, server, provider, sync.name] : undefined;
};

/**
 * That the Brain may read a source at `at` now, as SQL (the rule above):
 * false for anywhere the rule doesn't name. The syncs it may read are one
 * JSON value, read with `json_each`, so the statement binds the same few
 * values however many syncs a release declares: D1 binds at most 100 to a
 * statement, and a clause per sync, each binding its own, outgrew that.
 * `at` is read inside the subquery: a caller's column is named with its
 * table, never as one of `json_each`'s (`key`, `value`, `type`).
 */
export const brainMayRead = (at: BrainAt): SQL => {
  const readable = declaredSyncTypes().flatMap((type) => {
    const sync = declaredSyncOf(type);
    const how = sync === undefined ? undefined : readableOf(type, sync);
    return how === undefined ? [] : [how];
  });
  if (readable.length === 0) {
    return sql`0`;
  }
  return sql`EXISTS (SELECT 1 FROM json_each(${JSON.stringify(readable)}) AS brain_readable
    JOIN ${connections} AS ${reporting}
      ON ${reporting.id} = ${at.connectionId}
        AND ${reporting.serverKind} = 'native'
        AND ${reporting.server} = json_extract(brain_readable.value, '$[2]')
        AND ${reporting.provider} = json_extract(brain_readable.value, '$[3]')
    WHERE json_extract(brain_readable.value, '$[0]') = ${at.type}
      AND (
        (json_extract(brain_readable.value, '$[1]') = 0
          AND ${at.resource} = ''
          AND ${reporting.scope} = 'personal')
        OR (json_extract(brain_readable.value, '$[1]') = 1
          AND ${reporting.scope} = 'shared'
          AND EXISTS (SELECT 1 FROM ${syncPicks} AS ${picked}
            WHERE ${picked.connectionId} = ${at.connectionId}
              AND ${picked.feed} = json_extract(brain_readable.value, '$[4]')
              AND ${picked.place} = ${at.resource}))))`;
};
