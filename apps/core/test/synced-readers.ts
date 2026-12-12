import type { SourceReader } from "@grasp-os/shared/source-readers";
import { env } from "cloudflare:workers";

import type { SourceReaders, SourceRef } from "../src/brain-next.ts";
import { connectDb } from "./test-env.ts";

// A reader list copied from where a file lives reaches the Brain only
// through native sync of a person's own connection, and is read only
// while that connection is live (src/synced-pairs.ts). For tests of how
// such a list is read, a connection as connect and core keep one, with
// no provider behind it: connect holds it as its owner's and active, and
// core a source of it whose last listing that named everything ended
// when `readAt` says, and is never due, so no run of the sync reads it.

/** A time no fake clock of the tests reaches. */
const farOff = Date.parse("2100-01-01T00:00:00.000Z");

/**
 * A Google Drive connection of `ownerId`'s own, named `connectionId`,
 * whose sync last listed all it holds at `readAt` (by default at a time no
 * fake clock reaches, so it is live at any): its ID.
 */
export const syncedConnectionOf = async (
  ownerId: string,
  readAt = farOff,
  connectionId: string = crypto.randomUUID()
): Promise<string> => {
  const now = Date.now();
  await connectDb()
    .prepare(
      "INSERT INTO connections (id, provider, scope, owner_user_id, status, server_kind, server, created_at, updated_at) VALUES (?, 'google', 'personal', ?, 'active', 'native', 'google-workspace', ?, ?)"
    )
    .bind(connectionId, ownerId, now, now)
    .run();
  await env.DB.prepare(
    "INSERT INTO brain_sync_sources (connection_id, feed, place, person_id, provider, tenant, account, cursor, listing, listing_open, due_at, last_success_at, listed_at, added, changed, removed, relisting, relist_at, leaves_owed, kind, dropped, relist_catch_up) VALUES (?, 'drive', '', ?, 'google', 'acme.test', NULL, NULL, 1, 0, ?, ?, ?, 0, 0, 0, 0, ?, 0, NULL, 0, 0)"
  )
    .bind(connectionId, ownerId, farOff, readAt, readAt, farOff)
    .run();
  return connectionId;
};

/** `readers`, as copied through the connection `connectionId`. */
export const syncedReaders = (
  connectionId: string,
  readers: SourceReader[]
): SourceReaders => ({ kind: "readers", connectionId, readers });

/** A new key native sync could name for a file it copies through `connectionId`. */
export const syncedSourceOf = (connectionId: string): SourceRef => ({
  producer: "sync",
  id: `${connectionId}/1/${crypto.randomUUID()}`,
});
