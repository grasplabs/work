import { auditActorSchema, createAuditEvent } from "@grasp-os/shared/audit";
import type { AuditActor, AuditEvent } from "@grasp-os/shared/audit";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { errorName } from "@grasp-os/shared/log";
import { and, asc, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import {
  auditedBatch,
  outboxedEventWhere,
  uuidFromHash,
} from "../../audit/outbox.ts";
import {
  brainSyncDisconnects,
  brainSyncItems,
  brainSyncPicks,
  brainSyncSequences,
  brainSyncSources,
  notifications,
  personalAccounts,
} from "../../db/core/schema.ts";
import { inList } from "../../db/d1.ts";
import { workspace } from "../../platform/durable-objects.ts";
import { logErasureOwed } from "../../platform/owed-erasures.ts";
import { personalWorkspaceId } from "../../platform/personal-workspace.ts";
import { eraseOwnGroup, eraseSource, isBrainRestoring } from "../index.ts";
import { erasedPerPage, leaseMs, spend, stoppedFor } from "./budget.ts";
import type { Budget, FailedErasures } from "./budget.ts";
import { sourceRefOf, syncGroupOf } from "./keys.ts";
import { writesOf } from "./rows.ts";
import type { Database, Writes } from "./rows.ts";

// What a disconnect owes Brain sync: the connection closed at once, then
// its copies erased by the clock.

/** A disconnect that stopped a native connection, for the sync's erasure. */
export interface SyncDisconnect {
  connectionId: string;
  /** Whose own connection it was; null for a shared one. */
  personId: string | null;
  /** Connect's `connection.disconnect` event's ID. */
  request: string;
  actor: AuditActor;
  at: Date;
}

/**
 * Closes the disconnected connection for Brain sync, for
 * good, before connect's event leaves its outbox
 * (connections/captures/erasures.ts): for a person's own, everything synced
 * into their own store erased at once, in one call (the connection's group,
 * closed, so a late add in it is refused); then, for a shared one too, in one
 * batch, the connection closed here (nothing named under it again), its sources
 * gone, the notices that one of them stopped gone
 * (workflows/connector-source-notices.ts, which writes none once it is closed),
 * and the erasure of what it synced into the shared store owed to the clock
 * (`stepSyncErasure`). A repeat of the same disconnect changes nothing. Throws
 * when the Brain or the database failed: the disconnect is held for the next
 * drain.
 */
export const closeSyncOfDisconnect = async (
  env: Env,
  { connectionId, personId, request, actor, at }: SyncDisconnect
): Promise<void> => {
  // A shared connection put nothing in anyone's own store (`planOf`).
  const erased =
    personId === null
      ? 0
      : await eraseOwnGroup(env, {
          personId,
          group: syncGroupOf(connectionId),
          reason: "deleted",
        });
  if (personId !== null) {
    // The disconnect stays in connect's outbox until both stores agree.
    await workspace(env, personalWorkspaceId(personId)).eraseHomeSources(
      personId,
      { connectionId }
    );
  }
  const db = drizzle(env.DB);
  await db.batch([
    db
      .delete(personalAccounts)
      .where(eq(personalAccounts.connectionId, connectionId)),
    // Over the stand-in a disconnect wrote as it answered (`fenceDisconnect`)
    // alone: a repeat of a disconnect already closed changes nothing.
    db
      .insert(brainSyncDisconnects)
      .values({
        connectionId,
        request,
        actor: JSON.stringify(actor),
        requestedAt: at,
        erasing: true,
        erased,
      })
      .onConflictDoUpdate({
        target: brainSyncDisconnects.connectionId,
        set: {
          request,
          actor: JSON.stringify(actor),
          requestedAt: at,
          erasing: true,
          erased,
        },
        setWhere: sql`${brainSyncDisconnects.request} = ''`,
      }),
    db
      .delete(brainSyncSources)
      .where(eq(brainSyncSources.connectionId, connectionId)),
    db
      .delete(brainSyncPicks)
      .where(eq(brainSyncPicks.connectionId, connectionId)),
    db
      .delete(brainSyncSequences)
      .where(eq(brainSyncSequences.connectionId, connectionId)),
    db
      .delete(notifications)
      .where(
        and(
          eq(notifications.connectionId, connectionId),
          inList(notifications.type, [
            "brain_sync_stopped",
            "company_brain_sync_stopped",
          ])
        )
      ),
  ]);
};

/**
 * Closes a person's own native connection `connectionId` here as its
 * disconnect answers (connections.ts `disconnect`), before connect's
 * event of it is drained: a stand-in of the row that drain writes
 * (`closeSyncOfDisconnect`, which takes its place), naming no disconnect
 * and owing nothing, so every write fenced by `disconnectedSql` (sync's, and the
 * forgetting of single captures: connections/captures/forgetting.ts) stops at
 * once, while the Brain's erasures still wait for the drain. Safe to repeat.
 */
export const fenceDisconnect = async (
  env: Pick<Env, "DB">,
  connectionId: string
): Promise<void> => {
  const db = drizzle(env.DB);
  await db.batch([
    db
      .delete(personalAccounts)
      .where(eq(personalAccounts.connectionId, connectionId)),
    db
      .insert(brainSyncDisconnects)
      .values({
        connectionId,
        request: "",
        actor: null,
        requestedAt: new Date(),
        erasing: false,
        erased: 0,
      })
      .onConflictDoNothing(),
  ]);
};

/** The event that ends a disconnect's erasure: by who disconnected, when they did. */
const erasedEvent = async (
  row: typeof brainSyncDisconnects.$inferSelect
): Promise<AuditEvent> => ({
  ...createAuditEvent(
    {
      actor: auditActorSchema.parse(JSON.parse(row.actor ?? "null")),
      action: "brain.sync.erased",
      target: { type: "connection", id: row.connectionId },
      detail: { sources: row.erased },
    },
    "core"
  ),
  id: uuidFromHash(
    await sha256Hex(JSON.stringify(["brain.sync.erased", row.request]))
  ),
  at: row.requestedAt.toISOString(),
});

/**
 * Takes the erase a disconnect of `connectionId` owes for this run: its
 * row's lease, the token every statement of the erase is fenced by
 * (`writesOf`), unless another run holds it.
 */
const takeErasure = async (
  db: Database,
  budget: Budget,
  connectionId: string,
  leaseId: string
): Promise<Writes | undefined> => {
  const now = Date.now();
  spend(budget, 1);
  const [taken] = await db
    .update(brainSyncDisconnects)
    .set({ leaseId, leaseUntil: new Date(now + leaseMs) })
    .where(
      sql`${brainSyncDisconnects.connectionId} = ${connectionId} AND ${brainSyncDisconnects.erasing} = 1 AND (${brainSyncDisconnects.leaseUntil} IS NULL OR ${brainSyncDisconnects.leaseUntil} <= ${now})`
    )
    .returning({ connectionId: brainSyncDisconnects.connectionId });
  return taken === undefined
    ? undefined
    : writesOf({ db, token: leaseId, erasure: connectionId });
};

/**
 * Takes the erasure a disconnect of `connectionId` owes a step on, which
 * this run took (`write`), out of `budget`: each page begins with its
 * lease renewed, so an erase another run took over stops there; the keys
 * it gave the shared store erased and forgotten, a page at a time, and
 * once none is left, its rows forgotten and the erasure ended, with its
 * one event (`brain.sync.erased`, how many sources), in one batch, every
 * statement fenced by the same token. A step that fails leaves what it
 * erased forgotten; the next erases the rest, a key again without change.
 */
const stepSyncErasure = async (
  env: Env,
  db: Database,
  write: Writes,
  connectionId: string,
  budget: Budget
): Promise<void> => {
  const ofDisconnect = sql`${brainSyncDisconnects.connectionId} = ${connectionId}`;
  for (;;) {
    spend(budget, 1);
    // oxlint-disable-next-line no-await-in-loop -- a page at a time
    const [still] = await write
      .update(
        brainSyncDisconnects,
        { leaseUntil: new Date(Date.now() + leaseMs) },
        ofDisconnect
      )
      .returning({ connectionId: brainSyncDisconnects.connectionId });
    if (still === undefined) {
      return;
    }
    spend(budget, 1);
    // oxlint-disable-next-line no-await-in-loop -- a page at a time
    const page = await db
      .select({
        key: brainSyncItems.key,
        store: brainSyncItems.store,
        leaving: brainSyncItems.leaving,
        leavingStore: brainSyncItems.leavingStore,
      })
      .from(brainSyncItems)
      .where(
        sql`${brainSyncItems.connectionId} = ${connectionId} AND (${brainSyncItems.store} = 'shared' OR ${brainSyncItems.leavingStore} = 'shared')`
      )
      .orderBy(asc(brainSyncItems.feed), asc(brainSyncItems.itemId))
      .limit(erasedPerPage);
    if (page.length === 0) {
      break;
    }
    // Its key in the shared store, and the one it was leaving there when a
    // run stopped, if any.
    const keys = page.flatMap(({ key, store, leaving, leavingStore }) => [
      ...(store === "shared" ? [key] : []),
      ...(leavingStore === "shared" && leaving !== null ? [leaving] : []),
    ]);
    for (const key of keys) {
      spend(budget, 1);
      // oxlint-disable-next-line no-await-in-loop -- within the budget
      await eraseSource(env, {
        source: sourceRefOf(key),
        readers: { kind: "none" },
        reason: "deleted",
      });
    }
    spend(budget, 1);
    // oxlint-disable-next-line no-await-in-loop -- a page at a time
    await db.batch([
      write.delete(
        brainSyncItems,
        sql`${brainSyncItems.connectionId} = ${connectionId} AND ${inList(
          brainSyncItems.key,
          page.map(({ key }) => key)
        )}`
      ),
      write.update(
        brainSyncDisconnects,
        { erased: sql`${brainSyncDisconnects.erased} + changes()` },
        ofDisconnect
      ),
    ]);
  }
  spend(budget, 1);
  const row = await db
    .select()
    .from(brainSyncDisconnects)
    .where(
      and(
        eq(brainSyncDisconnects.connectionId, connectionId),
        eq(brainSyncDisconnects.erasing, true)
      )
    )
    .get();
  if (row === undefined) {
    return;
  }
  spend(budget, 1);
  await auditedBatch(env, db, [
    write.delete(
      brainSyncItems,
      sql`${brainSyncItems.connectionId} = ${connectionId}`
    ),
    write.update(
      brainSyncDisconnects,
      // Its event holds who disconnected: the row no longer needs to.
      { erasing: false, actor: null, leaseId: null, leaseUntil: null },
      ofDisconnect
    ),
    outboxedEventWhere(db, await erasedEvent(row), sql`changes() > 0`),
  ]);
};

/**
 * Takes every erasure a disconnect owes a step on (`stepSyncErasure`), oldest
 * first, each taken by this run first (`takeErasure`), out of `budget`. One
 * that fails is given up, logged with its connection and its error's name,
 * counted in `owed` and tried again at the next run.
 */
export const completeSyncErasures = async (
  env: Env,
  budget: Budget,
  leaseId: string,
  owed: FailedErasures
): Promise<void> => {
  const db = drizzle(env.DB);
  spend(budget, 1);
  const disconnects = await db
    .select({
      connectionId: brainSyncDisconnects.connectionId,
      requestedAt: brainSyncDisconnects.requestedAt,
    })
    .from(brainSyncDisconnects)
    .where(eq(brainSyncDisconnects.erasing, true))
    .orderBy(asc(brainSyncDisconnects.requestedAt));
  for (const { connectionId, requestedAt } of disconnects) {
    // oxlint-disable-next-line no-await-in-loop -- one erasure at a time
    const write = await takeErasure(db, budget, connectionId, leaseId);
    if (write === undefined) {
      continue;
    }
    try {
      // oxlint-disable-next-line no-await-in-loop -- one erasure at a time
      await stepSyncErasure(env, db, write, connectionId, budget);
    } catch (error) {
      // Given up, never left held until its lease runs out.
      // oxlint-disable-next-line no-await-in-loop -- one erasure at a time
      await write.update(
        brainSyncDisconnects,
        { leaseId: null, leaseUntil: null },
        sql`${brainSyncDisconnects.connectionId} = ${connectionId}`
      );
      if (stoppedFor(error, "budget")) {
        throw error;
      }
      owed.failed += isBrainRestoring(error) ? 0 : 1;
      logErasureOwed("brain.sync.erasure_owed", requestedAt, {
        connectionId,
        errorName: errorName(error),
      });
    }
  }
};
