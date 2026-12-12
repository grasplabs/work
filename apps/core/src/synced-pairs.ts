import type { ConnectionOwner } from "@grasp-os/shared/connect";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { log } from "@grasp-os/shared/log";
import { guestRole } from "@grasp-os/shared/roles";
import { readerProofMaxAgeMs } from "@grasp-os/shared/source-readers";
import { placesListing } from "@grasp-os/shared/sync";
import { sql } from "drizzle-orm";
import type { DrizzleD1Database } from "drizzle-orm/d1";

import { organizationId } from "./auth/membership-sql.ts";
import { brainSyncsTaken, feedOfType } from "./brain-syncs-taken.ts";
import {
  brainSyncSources,
  members,
  syncReaderPairs,
  users,
} from "./db/core/schema.ts";
import { nativeBrainSyncs } from "./native-tool-classes.gen.ts";
import { erasureBegan } from "./source-readers.ts";

// A file a person's own connection shares with colleagues, read only
// while that connection still reads it. Native sync copies such a file
// into the shared store (brain-sync.ts `planOf`), and erases the copies
// in the background once the connection is disconnected or its owner
// erased. Reading never waits on that erase: the Brain keeps each file
// for groups that pair the connection with one of the file's readers
// (`pairPrincipalOf`), and a read gives a person a pair's group only
// while both halves hold, from core's and connect's state as that read
// finds it (brain-next.ts `memberGroupsOf`):
//
// - The reader: an account they proved, its tenant, or a group they
//   proved, as for every copied reader list (source-readers.ts). Losing it
//   loses the pair.
// - The connection is live: connect has it as its owner's and active (one
//   waiting for a new sign-in, disconnected, or unknown is not), its owner
//   is a member, not a guest, neither banned (removed, or suspended by the
//   directory, whose sync waits, so nothing would see a file unshared or
//   deleted meanwhile) nor being erased, and each of its syncs that place
//   files by their readers ended a listing that named everything, begun
//   within `stalledAfterMs` and after their ban was last set or lifted
//   (`users.ban_changed_at`, auth/bans.ts): one begun before, or in the
//   same millisecond, whichever run or page of connect's ends it and
//   whenever, never counts.
//
// So the owner too reads nothing of the shared copies once the
// connection is gone, a reconnect after a disconnect (a new connection)
// shows only what it reads itself, another owner's copy of the same file
// is its own connection's pairs, and a company connection's places, kept
// for their place's group, are untouched. Which readers each file names
// is kept in `sync_reader_pairs`, by the file: written with the readers
// (`readerPrincipalsOf`), the readers a new list leaves out deleted once
// the Brain has it and all of a file's once the Brain erased it
// (brain-next.ts `keepPairs`), and deleted with what the connection kept
// (a disconnect's erasure, its owner's) and with an erased colleague's
// tokens. So a connection's pairs are those of the files it shares now,
// and a reader's room holds no pair of a file since unshared or deleted.

/**
 * How long ago a person's own connection may have begun the last listing
 * that named all its files before what it shared is hidden from everyone:
 * two days. Every source lists everything again once a day (brain-sync.ts
 * `relistMs`, at a time of day of its own), and only the end of such a
 * listing says every file's readers were read again since it began
 * (`listed_at`, when it began): a page of changes, or the first page of a
 * listing, says nothing of the files it doesn't name. So the last such
 * listing of a healthy source began at most a day ago, and one relist
 * that fails or is missed is still within the bound; a second hides it. A
 * product choice, fixed here.
 */
export const stalledAfterMs = 2 * readerProofMaxAgeMs;

/**
 * The syncs that place a person's own files by their readers, each as
 * `<provider>/<feed>`: every declared sync core takes whose `routes` are
 * `readers` (brain-syncs-taken.ts), by the providers that declare it.
 * A native sync's files always are (brain-sync.ts `syncPage`).
 */
const declaredByReaders: readonly string[] = Object.entries(
  nativeBrainSyncs
).flatMap(([provider, types]) =>
  types.flatMap((type) => {
    const feed = feedOfType(type);
    return Object.hasOwn(brainSyncsTaken, type) &&
      brainSyncsTaken[type]?.routes === "readers" &&
      feed !== undefined
      ? [`${provider}/${feed}`]
      : [];
  })
);

/**
 * The Brain's group of a pair (`sync_reader_pairs`): the person's own
 * connection `connectionId` and one of the readers a file synced through
 * it names (`principal`, as source-readers.ts `readerPrincipalsOf` names
 * it). A hash of the two, so it fits a principal, under its own kind,
 * which no other group of core's has; JSON keeps the halves apart.
 */
export const pairPrincipalOf = async (
  connectionId: string,
  principal: string
): Promise<string> =>
  `pair:${await sha256Hex(JSON.stringify([connectionId, principal]))}`;

/**
 * Of every person's own connection a file shared with one of `principals`
 * (the reader's own, as source-readers.ts `heldPrincipalsOf` names them),
 * those live as core keeps it at `now`, each with its owner: the only
 * ones whose owners a read asks connect for. Live, while its owner is a
 * member, not a guest, neither banned nor being erased, and each of its
 * syncs that place files by readers last ended a listing that named
 * everything, begun within `stalledAfterMs` of `now` (exactly at the
 * bound too) and after the owner's ban was last set or lifted
 * (`users.ban_changed_at`). After it strictly: both times are the
 * platform's clock (core stamps the ban and a native listing's start,
 * connect a declared one's), with no margin for skew between the two
 * Workers, so a listing that began in the same millisecond as the lift
 * fails closed and waits for the next. In one order, so a reader past the
 * bound of groups leaves out the same pairs each read (`heldPairsOf`).
 */
export const pairedConnectionsOf = async (
  db: DrizzleD1Database,
  principals: readonly string[],
  now: number
): Promise<{ connectionId: string; personId: string }[]> => {
  if (principals.length === 0) {
    return [];
  }
  const s = brainSyncSources;
  return await db
    .select({
      connectionId: s.connectionId,
      personId: sql<string>`${s.personId}`,
    })
    .from(s)
    .innerJoin(users, sql`${users.id} = ${s.personId}`)
    .where(
      sql`${s.personId} IS NOT NULL AND ${s.dropped} = 0 AND ${s.place} <> ${placesListing}
        AND (${s.kind} = 'file' OR ${s.provider} || '/' || ${s.feed} IN (SELECT value FROM json_each(${JSON.stringify(declaredByReaders)})))
        AND EXISTS (SELECT 1 FROM ${syncReaderPairs} WHERE ${syncReaderPairs.connectionId} = ${s.connectionId} AND ${syncReaderPairs.principal} IN (SELECT value FROM json_each(${JSON.stringify(principals)})))
        AND EXISTS (SELECT 1 FROM ${members} WHERE ${members.organizationId} = ${organizationId} AND ${members.userId} = ${s.personId} AND ${members.role} <> ${guestRole})
        AND NOT ${users.banned}
        AND NOT ${erasureBegan(s.personId)}`
    )
    .groupBy(s.connectionId, s.personId)
    .having(
      sql`count(*) = sum(${s.listedAt} >= ${now - stalledAfterMs} AND (${users.banChangedAt} IS NULL OR ${s.listedAt} > ${users.banChangedAt}))`
    )
    .orderBy(s.connectionId);
};

/**
 * Of `paired`, those connect has as their owner's and active now
 * (`owners`, read at this read): a disconnect, or a grant that waits for
 * a new sign-in, hides them from the moment connect knows it, before its
 * event reaches core. One connect doesn't know is nobody's.
 */
export const liveOf = (
  paired: readonly { connectionId: string; personId: string }[],
  owners: ReadonlyMap<string, ConnectionOwner>
): { connectionId: string; personId: string }[] =>
  paired.filter(({ connectionId, personId }) => {
    const owner = owners.get(connectionId);
    return owner?.status === "active" && owner.ownerUserId === personId;
  });

/**
 * The pairs' groups the member `reader` holds: of the connections `live`
 * (`pairedConnectionsOf`, `liveOf`), those with one of `principals` that a
 * file names, at most `room` of them, in one order, so a reader past the
 * bound of groups leaves out the same ones each read: their own
 * connections' first, so what they shared themselves is never left out
 * for a colleague's, then by connection, then in the order of
 * `principals`. Leaving any out hides what they hold, and is logged, with
 * counts alone (`left` counts at least one for each connection not asked).
 *
 * What it reads is the distinct pairs, never the files: one probe of the
 * index on (connection, reader) for each connection asked and each of
 * `principals`, however many files name the pair. Each live connection
 * has a pair (`pairedConnectionsOf` found one), so no more than `room` + 1
 * connections are asked: at worst (`readerGroupsMax` - their own groups +
 * 1) × `principals` probes, for a reader whom more than a reader's room of
 * colleagues' connections share with, with their few accounts and
 * tenants and the groups a list named (source-readers.ts
 * `heldPrincipalsOf`): 1,000 × 10 is 10,000 probes.
 */
export const heldPairsOf = async (
  db: DrizzleD1Database,
  reader: string,
  live: readonly { connectionId: string; personId: string }[],
  principals: readonly string[],
  room: number
): Promise<string[]> => {
  if (live.length === 0 || principals.length === 0) {
    return [];
  }
  const most = Math.max(0, room);
  const held = [...new Set(principals)];
  const ordered = [
    ...live.filter(({ personId }) => personId === reader),
    ...live.filter(({ personId }) => personId !== reader),
  ].map(({ connectionId }) => connectionId);
  const asked = ordered.slice(0, most + 1);
  const found = await db.all<{ connectionId: string; principal: string }>(
    sql`SELECT c.value AS connectionId, p.value AS principal
      FROM json_each(${JSON.stringify(asked)}) AS c
      CROSS JOIN json_each(${JSON.stringify(held)}) AS p
      WHERE EXISTS (SELECT 1 FROM ${syncReaderPairs} WHERE ${syncReaderPairs.connectionId} = c.value AND ${syncReaderPairs.principal} = p.value)
      ORDER BY c.key, p.key
      LIMIT ${most + 1}`
  );
  const left =
    Math.max(0, found.length - most) + (ordered.length - asked.length);
  if (left > 0) {
    log.warn("brain.reader_pairs_left_out", { room: most, left });
  }
  return await Promise.all(
    found
      .slice(0, most)
      .map(
        async ({ connectionId, principal }) =>
          await pairPrincipalOf(connectionId, principal)
      )
  );
};

/**
 * The statement that keeps, of the readers kept for the file `source`
 * (its key in the Brain), only `principals`: once the Brain holds it for
 * them, or nothing (`[]`), once the Brain erased it or holds it for no
 * reader's pair. Run only after the Brain's write: until then the readers
 * of the version the Brain holds stay, so nobody loses a file before its
 * new readers reach the Brain.
 */
export const keptPairsOf = (
  db: DrizzleD1Database,
  source: string,
  principals: readonly string[]
) =>
  db
    .delete(syncReaderPairs)
    .where(
      sql`${syncReaderPairs.source} = ${source} AND ${syncReaderPairs.principal} NOT IN (SELECT value FROM json_each(${JSON.stringify(principals)}))`
    );
