import {
  brainConnectionsMax,
  brainDroppedMax,
  compareBrainConnections,
} from "@grasp-os/shared/brain-sync";
import type {
  BrainPolled,
  BrainSourcesHeld,
  BrainSyncPlaces,
} from "@grasp-os/shared/brain-sync";
import { errorName, log } from "@grasp-os/shared/log";
import type { PersonalConnection } from "@grasp-os/shared/sync";
import { and, gt, sql } from "drizzle-orm";

import { erasureBegan } from "../../auth/membership-sql.ts";
import { hiddenAmong } from "../../connections/hidden-connectors.ts";
import {
  brainSyncPicks,
  brainSyncSources,
  connectionAudiences,
} from "../../db/core/schema.ts";
import { pollMs, spend } from "./budget.ts";
import type { Budget } from "./budget.ts";
import { hideUnpickedPlaces } from "./dropped-places.ts";
import { audienced, disconnectedSql, placeKeyOf } from "./rows.ts";
import type { Database } from "./rows.ts";
import { brainSyncsTaken, feedsTaken } from "./taken.ts";

// The connections and places Brain sync reads, settled with connect at
// each run.

/**
 * The people's own connections connect lists now (`personalConnections`:
 * active, of a connector of the release, their person's erasure not
 * begun, whatever syncs it has), a page at a time, by connection: core
 * names them to connect for their declared syncs (`brainConnections`).
 * Each one's tenant and own account are written onto the rows of its
 * syncs in the statement that checks, as of the write,
 * that the row is its person's, and that no disconnect closed the
 * connection nor their erasure began: a connection connect lists is
 * never written onto another's rows, nor onto a row core may no longer
 * keep anything through.
 */
export const refreshPersonal = async (
  env: Env,
  db: Database,
  budget: Budget
): Promise<Map<string, PersonalConnection>> => {
  const personal = new Map<string, PersonalConnection>();
  let after: string | null = null;
  do {
    spend(budget, 1);
    // oxlint-disable-next-line no-await-in-loop -- a page at a time
    const page = await env.CONNECT.personalConnections({ after });
    const statements = page.connections.map((listed) => {
      personal.set(listed.connectionId, listed);
      const { connectionId, ownerUserId, tenant, account } = listed;
      return db
        .update(brainSyncSources)
        .set({ tenant, account })
        .where(
          sql`${brainSyncSources.connectionId} = ${connectionId} AND ${brainSyncSources.personId} = ${ownerUserId}
            AND (${brainSyncSources.tenant} IS NOT ${tenant} OR ${brainSyncSources.account} IS NOT ${account})
            AND NOT ${disconnectedSql(connectionId)} AND NOT ${erasureBegan(ownerUserId)}`
        );
    });
    const [first, ...rest] = statements;
    if (first !== undefined) {
      spend(budget, 1);
      // oxlint-disable-next-line no-await-in-loop -- a page at a time
      await db.batch([first, ...rest]);
    }
    after = page.next;
  } while (after !== null);
  return personal;
};

/**
 * The connections the Brain reads declared syncs of, as core names them
 * to connect: each shared connection with an audience, none whose records
 * an erasure is erasing or a disconnect closed, and each person's own
 * connection connect listed this run (`personal`, from `refreshPersonal`:
 * active, their person's erasure not begun). None whose entry an admin hid:
 * connect stops reading it, as it does any not named, while the Brain keeps
 * what it has, and reads it from the start once the entry is offered again.
 * Finish both listings before naming anything: an interruption must never
 * look like a revocation.
 */
const brainConnections = async (
  env: Env,
  db: Database,
  budget: Budget,
  personal: ReadonlyMap<string, PersonalConnection>
): Promise<string[]> => {
  const named = new Set(personal.keys());
  const id = connectionAudiences.connectionId;
  let after: string | undefined;
  do {
    spend(budget, 1);
    // oxlint-disable-next-line no-await-in-loop -- each page starts after the last
    const rows = await db
      .select({ connectionId: id })
      .from(connectionAudiences)
      .where(
        and(
          sql`${audienced(sql`${id}`)} AND NOT ${disconnectedSql(sql`${id}`)}`,
          after === undefined ? undefined : gt(id, after)
        )
      )
      .orderBy(id)
      .limit(brainConnectionsMax);
    for (const { connectionId } of rows) {
      named.add(connectionId);
    }
    after =
      rows.length === brainConnectionsMax
        ? rows.at(-1)?.connectionId
        : undefined;
  } while (after !== undefined);
  const hidden = await hiddenAmong(env, [...named], (calls) => {
    spend(budget, calls);
  });
  return [...named]
    .filter((connectionId) => !hidden.has(connectionId))
    .toSorted(compareBrainConnections);
};

/**
 * The version of the picks core holds (`brainSyncPicks`) of each
 * connection's sync `picks` names, by `placeKeyOf` with no place, in one
 * statement.
 */
const picksVersionsOf = async (
  db: Database,
  budget: Budget,
  picks: readonly BrainSyncPlaces[]
): Promise<Map<string, number>> => {
  if (picks.length === 0) {
    return new Map();
  }
  spend(budget, 1);
  const rows = await db
    .select({
      connectionId: brainSyncPicks.connectionId,
      feed: brainSyncPicks.feed,
      version: brainSyncPicks.version,
    })
    .from(brainSyncPicks)
    .where(
      sql`${brainSyncPicks.connectionId} IN (SELECT value FROM json_each(${JSON.stringify(
        [...new Set(picks.map(({ connectionId }) => connectionId))]
      )}))`
    );
  return new Map(
    rows.map(({ connectionId, feed, version }) => [
      placeKeyOf({ connectionId, feed, place: "" }),
      version,
    ])
  );
};

/**
 * What core's copy follows of connect's answer, each as whose it is: an
 * admin's picks only of a shared connection (none of `personal`) and a
 * sync of picked places, as no person's; a listing only of a person's own
 * connection and a sync of listed places, as the connection's person
 * (`personal`, core's own record of it). Any other entry is passed over:
 * a pick never stands in for a person's listing, nor the reverse.
 */
const followedOf = (
  answer: BrainSourcesHeld,
  personal: ReadonlyMap<string, PersonalConnection>
): (BrainSyncPlaces & { personId: string | null })[] => {
  const picked = feedsTaken(false);
  const listedFeeds = feedsTaken(true);
  return [
    ...answer.picks.flatMap((picks) =>
      personal.has(picks.connectionId) || !picked.has(picks.feed)
        ? []
        : [{ ...picks, personId: null }]
    ),
    ...answer.listed.flatMap((listing) => {
      const personId = personal.get(listing.connectionId)?.ownerUserId;
      return personId === undefined || !listedFeeds.has(listing.feed)
        ? []
        : [{ ...listing, personId }];
    }),
  ];
};

/** Hide places missing from newer picks or listings before taking any pages. */
const followBrainPlaces = async (
  env: Env,
  db: Database,
  budget: Budget,
  personal: ReadonlyMap<string, PersonalConnection>,
  answer: BrainSourcesHeld
): Promise<void> => {
  const followed = followedOf(answer, personal);
  const heldPicks = await picksVersionsOf(db, budget, followed);
  for (const { connectionId, feed, version, places, personId } of followed) {
    // Core holds these picks, or newer, hidden already in their batch.
    if (
      (heldPicks.get(placeKeyOf({ connectionId, feed, place: "" })) ?? -1) >=
      version
    ) {
      continue;
    }
    spend(budget, 1);
    // oxlint-disable-next-line no-await-in-loop -- one connection's sync at a time
    await hideUnpickedPlaces(env, {
      connectionId,
      feed,
      picks: places,
      version,
      personId,
    });
  }
};

/** What core and connect settled of the Brain's declared syncs at a run. */
export interface AtConnect {
  /** The connections core named. */
  named: ReadonlySet<string>;
  /** The people's own connections connect listed (`refreshPersonal`). */
  personal: ReadonlyMap<string, PersonalConnection>;
  /** The dropped places connect reads no more, which core may erase now. */
  erasable: ReadonlySet<string>;
  /** What connect polled of the sources that were due (`BrainSourcesHeld`). */
  polled?: BrainPolled | undefined;
}

/**
 * Names to connect what the Brain reads of declared syncs: the
 * connections (`brainConnections`), the syncs it takes, and the places
 * core dropped and hasn't erased yet, which connect reads no more from
 * this call on, its index of each erased. Then core's copy of the picks
 * follows connect's (`hideUnpickedPlaces`, by their version, so a save
 * core stopped short of learning of still lands), and of the places each
 * person's own connection lists (`personal`, by its person) alike: picks
 * only of a shared connection's sync of picked places, a listing only of
 * a person's own connection's sync of listed places, any other entry
 * passed over (`followedOf`). Of the dropped
 * places, those connect no longer reads may be erased: never one connect
 * still reads from an index that remembers what it sent, so a place
 * picked again is read from nothing. If a call fails, no pages are
 * taken or dropped places erased until a run covers all ranges.
 */
export const syncAtConnect = async (
  env: Env,
  db: Database,
  budget: Budget,
  personal: ReadonlyMap<string, PersonalConnection>
): Promise<AtConnect | undefined> => {
  const connections = await brainConnections(env, db, budget, personal);
  spend(budget, 1);
  const dropped = await db
    .select({
      connectionId: brainSyncSources.connectionId,
      feed: brainSyncSources.feed,
      place: brainSyncSources.place,
    })
    .from(brainSyncSources)
    .where(sql`${brainSyncSources.dropped} = 1`)
    .orderBy(
      brainSyncSources.connectionId,
      brainSyncSources.feed,
      brainSyncSources.place
    )
    .limit(brainDroppedMax);
  // Cover even an empty set, gaps between pages and the tail beyond
  // the last named ID. Those are exactly where revoked connections lie.
  const ranges = [];
  let offset = 0;
  do {
    const after = connections[offset - 1] ?? null;
    const page = connections.slice(offset, offset + brainConnectionsMax);
    offset += page.length;
    const through = offset < connections.length ? (page.at(-1) ?? null) : null;
    // Dropped places have the same ordering and may belong to a connection
    // no longer named. Send each with the range that can stop its source.
    const next =
      through === null
        ? -1
        : dropped.findIndex(
            ({ connectionId }) =>
              compareBrainConnections(connectionId, through) > 0
          );
    const places = dropped.splice(0, next < 0 ? dropped.length : next);
    ranges.push({ after, through, page, places });
  } while (offset < connections.length);

  // Rotate the first range every tick so every range gets a turn at
  // the shared listing window. Connect polls once the walk wraps around.
  const first = Math.floor(Date.now() / pollMs) % ranges.length;
  const erasable = new Set<string>();
  let progress: BrainSourcesHeld["next"];
  let polled: BrainPolled | undefined;
  for (const { after, through, page, places } of [
    ...ranges.slice(first),
    ...ranges.slice(0, first),
  ]) {
    spend(budget, 1);
    let answer: BrainSourcesHeld;
    try {
      // oxlint-disable-next-line no-await-in-loop -- one complete range at a time
      answer = await env.CONNECT.syncBrainSources({
        connections: page,
        range: { after, through, progress },
        syncs: Object.keys(brainSyncsTaken),
        dropped: places,
      });
    } catch (error) {
      log.warn("brain.sync.connect_failed", { errorName: errorName(error) });
      return undefined;
    }
    progress = answer.next;
    ({ polled } = answer);
    // oxlint-disable-next-line no-await-in-loop -- bound the picks and listings kept at once
    await followBrainPlaces(env, db, budget, personal, answer);
    const held = new Set(answer.held.map(placeKeyOf));
    for (const place of places.map(placeKeyOf)) {
      if (!held.has(place)) {
        erasable.add(place);
      }
    }
  }
  if (progress !== undefined) {
    return undefined;
  }
  return { named: new Set(connections), personal, erasable, polled };
};
