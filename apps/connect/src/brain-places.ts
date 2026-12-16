import { toolClassOf } from "@grasp-os/shared/connect";
import { sql } from "drizzle-orm";
import type { SQL, SQLWrapper } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";

import {
  brainListedPlaces,
  brainListings,
  connections,
  syncPicks,
} from "./db/schema.ts";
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
// - A sync without places reads only a personal connection, the whole
//   account, and only where its read action
//   takes no place, as the SDK has it (`builtSync`); a sync of places the
//   account lists itself (a mailbox's folders) reads a personal connection
//   alone too, and only at a place connect listed of it, for that sync,
//   in its last whole listing (`brain_listed_places`, brain-listings.ts):
//   never one a page, a source row or another connection's or sync's list
//   names. A shared connection's account is one person's mailbox or
//   drive, never the company's: on it only a sync of picked places reads,
//   at a place an admin has picked for it there, and a personal connection
//   never reads one. A picked Google shared drive must also appear in
//   the account's last complete membership listing. A partial listing
//   never admits a new drive or revokes one the account still sees.
// - Nothing else, failing closed.

// Aliased, so a column the caller passes in (a source's, which may sit in
// a query that joins `connections`, `sync_picks` or
// `brain_listed_places` itself) is never read
// as the subquery's own.
const reporting = alias(connections, "brain_reporting");
const picked = alias(syncPicks, "brain_picked");
const listed = alias(brainListedPlaces, "brain_listed");

/** Where a source is, as SQL or values: its connection, type and place. */
export interface BrainAt {
  connectionId: SQLWrapper | string;
  type: SQLWrapper | string;
  resource: SQLWrapper | string;
}

/**
 * A sync the rule lets the Brain read, as the SQL below reads it: its
 * type; how (`How`); the connector a connection must report it on, and
 * its provider; and its name, which an admin's picks and connect's
 * listings name it by.
 */
type Readable = [
  type: string,
  how: How,
  server: string,
  provider: string,
  feed: string,
];

/**
 * How the Brain reads a sync: a personal connection's whole account (0),
 * places an admin picked on a shared connection (1), or places connect
 * listed of a personal connection's account (2), or places both picked
 * and listed on a shared connection (3).
 */
type How = 0 | 1 | 2 | 3;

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
  if (kind === "picked") {
    // Drive lists memberships. SharePoint's site search offers choices
    // but absence from search says nothing about a library's permissions.
    const membership = type === "google-workspace/shared-drives";
    return [type, membership ? 3 : 1, server, provider, sync.name];
  }
  return kind === "listed" ? [type, 2, server, provider, sync.name] : undefined;
};

/** How the Brain may read the release's sync of type `type`, if at all. */
const howOf = (type: string): Readable | undefined => {
  const sync = declaredSyncOf(type);
  return sync === undefined ? undefined : readableOf(type, sync);
};

/**
 * Of `types`, the release's syncs the Brain reads at places connect lists
 * of a personal account, and optionally the memberships of a shared one.
 * Memberships constrain picks and never create sources by themselves.
 */
export const brainListedSyncsOf = (
  types: readonly string[],
  includeMemberships = false
): DeclaredEvent[] =>
  [...new Set(types)].flatMap((type) => {
    const sync = declaredSyncOf(type);
    if (sync === undefined) {
      return [];
    }
    const how = readableOf(type, sync)?.[1];
    return how === 2 || (includeMemberships && how === 3) ? [sync] : [];
  });

/** Whether the current pick appears in the previous or incoming listing. */
export const listedPick = (whole: boolean): SQL =>
  sql`EXISTS (SELECT 1 FROM ${brainListedPlaces} AS ${listed}
    WHERE ${listed.connectionId} = ${syncPicks.connectionId}
      AND ${listed.feed} = ${syncPicks.feed}
      AND ${listed.whole} = ${whole ? 1 : 0}
      AND ${listed.place} = ${syncPicks.place})`;

/**
 * The picks core should keep. Only a completed membership listing can
 * withdraw a pick. Until the first completes, preserve prior data even if
 * the provider is down. Reads themselves still require membership below.
 */
export const effectivePick = (): SQL =>
  sql`(NOT EXISTS (SELECT 1 FROM ${brainListings}
    WHERE ${brainListings.connectionId} = ${syncPicks.connectionId}
      AND ${brainListings.feed} = ${syncPicks.feed}
      AND ${brainListings.listedAt} IS NOT NULL)
    OR ${listedPick(true)})`;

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
    const how = howOf(type);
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
        OR (json_extract(brain_readable.value, '$[1]') IN (1, 3)
          AND ${reporting.scope} = 'shared'
          AND EXISTS (SELECT 1 FROM ${syncPicks} AS ${picked}
            WHERE ${picked.connectionId} = ${at.connectionId}
              AND ${picked.feed} = json_extract(brain_readable.value, '$[4]')
              AND ${picked.place} = ${at.resource}))
        OR (json_extract(brain_readable.value, '$[1]') = 2
          AND ${at.resource} <> ''
          AND ${reporting.scope} = 'personal'))
      AND (json_extract(brain_readable.value, '$[1]') IN (0, 1)
          OR EXISTS (SELECT 1 FROM ${brainListedPlaces} AS ${listed}
            WHERE ${listed.connectionId} = ${at.connectionId}
              AND ${listed.feed} = json_extract(brain_readable.value, '$[4]')
              AND ${listed.whole} = 1
              AND ${listed.place} = ${at.resource})))`;
};
