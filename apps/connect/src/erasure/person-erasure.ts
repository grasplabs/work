import { erasePersonalSchema } from "@grasp-os/shared/connections";
import { connectionErrors } from "@grasp-os/shared/connections-api";
import { and, eq, ne, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { recordEvents } from "../audit.ts";
import { disconnectPersonal } from "../credentials/oauth.ts";
import { revokeOwedOf } from "../credentials/revocations.ts";
import {
  aiProviderKeys,
  brainListedPlaces,
  brainListings,
  callChanges,
  chatSecrets,
  connections,
  connectionToolChoices,
  connectionTools,
  connectorEvents,
  erasedPeople,
  eventSources,
  idempotentCalls,
  oauthFlows,
  pendingActions,
} from "../db/schema.ts";
import { mayHoldIndex } from "../events/event-sources.ts";
import { eraseIndexOf } from "../sync/declared-syncs.ts";

// Erasing a person (GRA-903, GRA-1183), connect's part, for core only, for
// someone an admin removed and then erased (core's
// organization/erasure/person-erasure.ts). Nothing of theirs is emptied while a
// grant of theirs may still be live at its provider: core's clock asks again
// until it isn't.
//
// - A connection of theirs still live (one being made with a key
//   when they were removed, say) is stopped as any removal stops it
//   (`disconnectPersonal`). Where its provider won't take the revoke, the
//   revoke is owed, with a sealed copy of its tokens
//   (src/credentials/revocations.ts), as is one owed for a grant asked to
//   connect again: this asks again for every revoke of theirs still owed, since
//   their removal too, and refuses (`connection.erase_pending`) while any is.
//
// First of all, connect marks that their erasure began (`erased_people`),
// and from then makes nothing of theirs again: no connection a flow of
// theirs still under way finishes (credentials/oauth.ts), no change a call
// through one of their connections still under way made
// (calls/recorded-changes.ts). Each checks the mark in the statement that
// writes, so nothing lands after the batch below emptied what was theirs.
//
// Then the index of each sync source of their connections (sync/sync-index.ts),
// erased for good: the record IDs, hashes and checkpoints of what their
// accounts held. Each is erased before its source's row goes, which lists
// it until then: one that fails throws, with nothing below done, and
// core's clock asks again, so their erasure completes only once no index
// of theirs is left. A read of theirs still in flight writes nothing
// after it: its index refuses its source, and their mark refuses its
// events.
//
// Then, in one batch, everything of theirs left in connect: who their
// accounts were at each provider, on their disconnected connections only,
// what the calls made through those connections returned and changed,
// and any flow or held action of theirs, recorded every time it runs to
// the end, with how many indexes it erased. Should one of their
// connections be live after it, against their mark, this
// refuses, and the next try stops it. Their connections' rows
// stay, empty of them, as the IDs the audit log and the company's records
// name. Calls made for them through the company's shared connections are
// the company's (Nick's D3), and stay.

/** Their personal connections, as SQL: every one, live or disconnected. */
const theirConnections = (ownerUserId: string) =>
  and(
    eq(connections.scope, "personal"),
    eq(connections.ownerUserId, ownerUserId)
  );

/** Refuses: something of theirs may still be live at a provider. */
const pending = (): Error =>
  connectionErrors.create("connection.erase_pending");

/** Whether a connection of `ownerUserId`'s is live. */
const anyLive = async (env: Env, ownerUserId: string): Promise<boolean> => {
  const [live] = await drizzle(env.DB)
    .select({ id: connections.id })
    .from(connections)
    .where(
      and(theirConnections(ownerUserId), ne(connections.status, "disconnected"))
    )
    .limit(1);
  return live !== undefined;
};

/**
 * Marks their erasure begun and drops their personal AI key in the same
 * transaction. Every insert of a connection or personal key of theirs
 * refuses them from then on, a flow already under way included.
 */
export const beginErasure = async (
  env: Env,
  request: unknown
): Promise<void> => {
  const { ownerUserId } = connectionErrors.parse(
    "connection.invalid",
    erasePersonalSchema,
    request
  );
  const db = drizzle(env.DB);
  await db.batch([
    db
      .insert(erasedPeople)
      .values({ userId: ownerUserId, beganAt: new Date() })
      .onConflictDoNothing(),
    db
      .delete(aiProviderKeys)
      .where(
        and(
          eq(aiProviderKeys.scope, "personal"),
          eq(aiProviderKeys.ownerUserId, ownerUserId)
        )
      ),
  ]);
};

/**
 * Erases everything of `ownerUserId`'s in connect, as core asks once an
 * admin erased them. Safe to ask again: what is gone stays gone. Answers
 * how many of their connections it emptied.
 */
export const erasePersonal = async (
  env: Env,
  request: unknown
): Promise<{ connections: number }> => {
  const { ownerUserId } = connectionErrors.parse(
    "connection.invalid",
    erasePersonalSchema,
    request
  );
  // Before anything else: from here on, connect makes nothing of theirs.
  await beginErasure(env, { ownerUserId });
  // Stopped, their flows spent and what waited for them dropped, as for
  // anyone removed: a revoke their provider wouldn't take is owed, tokens
  // kept, and asked again now with any owed since they were removed.
  await disconnectPersonal(env, { person: null, ownerUserIds: [ownerUserId] });
  if (
    (await revokeOwedOf(env, ownerUserId)) ||
    (await anyLive(env, ownerUserId))
  ) {
    throw pending();
  }
  const db = drizzle(env.DB);
  // Their sources that may have a sync index: no source of theirs starts
  // once their erasure began (events/event-listening.ts), so these are all
  // there are.
  const sources = await db
    .select()
    .from(eventSources)
    .where(
      sql`${eventSources.connectionId} IN (
        SELECT ${connections.id} FROM ${connections}
        WHERE ${theirConnections(ownerUserId)}
      )`
    );
  const indexed = sources.filter((source) => mayHoldIndex(source.type));
  await Promise.all(
    indexed.map(async (source) => {
      await eraseIndexOf(env, source);
    })
  );
  const [owned] = await db
    .select({ count: sql<number>`count(*)` })
    .from(connections)
    .where(
      and(theirConnections(ownerUserId), eq(connections.status, "disconnected"))
    );
  const count = owned?.count ?? 0;
  // Their disconnected connections, as SQL, however many they had: by
  // their owner, never a list of IDs.
  const theirs = sql`(
    SELECT ${connections.id} FROM ${connections}
    WHERE ${theirConnections(ownerUserId)}
      AND ${connections.status} = 'disconnected'
  )`;
  await recordEvents(
    env,
    [
      {
        actor: { type: "system" },
        action: "connection.person_erased",
        target: { type: "person", id: ownerUserId },
        detail: {
          ownerUserId,
          connections: count,
          syncIndexes: indexed.length,
        },
      },
    ],
    [
      db
        .update(connections)
        .set({
          accountId: null,
          accountName: null,
          accountEmail: null,
          verifiedEmail: null,
          verifiedEmailAt: null,
          pastVerifiedEmails: null,
          readerGroups: null,
          readerGroupsAt: null,
          readerGroupsTriedAt: null,
          readerGroupsReading: null,
          accountAddresses: null,
          accountSenders: null,
          updatedAt: new Date(),
        })
        .where(
          and(
            theirConnections(ownerUserId),
            eq(connections.status, "disconnected")
          )
        ),
      db.delete(chatSecrets).where(eq(chatSecrets.userId, ownerUserId)),
      db
        .delete(idempotentCalls)
        .where(sql`${idempotentCalls.connectionId} IN ${theirs}`),
      db
        .delete(callChanges)
        .where(sql`${callChanges.connectionId} IN ${theirs}`),
      // What their connections read for workflows: the mailboxes and items
      // still to deliver, which name them and hold their provider's data.
      db
        .delete(connectorEvents)
        .where(sql`${connectorEvents.connectionId} IN ${theirs}`),
      db
        .delete(eventSources)
        .where(sql`${eventSources.connectionId} IN ${theirs}`),
      // Connect's listings of their accounts' places for the Brain (their
      // folders' IDs), the list and the listing alike.
      db
        .delete(brainListedPlaces)
        .where(sql`${brainListedPlaces.connectionId} IN ${theirs}`),
      db
        .delete(brainListings)
        .where(sql`${brainListings.connectionId} IN ${theirs}`),
      // The tools their connections' servers listed for them, which a
      // server may word for its person.
      db
        .delete(connectionTools)
        .where(sql`${connectionTools.connectionId} IN ${theirs}`),
      // What they chose each tool of their own connections may do, which
      // names them.
      db
        .delete(connectionToolChoices)
        .where(sql`${connectionToolChoices.connectionId} IN ${theirs}`),
      db
        .delete(pendingActions)
        .where(eq(pendingActions.onBehalfOf, ownerUserId)),
      db.delete(oauthFlows).where(eq(oauthFlows.userId, ownerUserId)),
    ]
  );
  // Their mark refuses a new connection; should one be live even so, the
  // next try stops it.
  if (await anyLive(env, ownerUserId)) {
    throw pending();
  }
  return { connections: count };
};
