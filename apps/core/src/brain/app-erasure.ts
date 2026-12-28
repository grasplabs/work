import { auditEventSchema } from "@grasp-os/shared/audit";
import type { AuditActor } from "@grasp-os/shared/audit";
import { sha256Hex } from "@grasp-os/shared/encoding";
import type { AppId, StoreId } from "@grasp-os/shared/ids";
import { appIdSchema } from "@grasp-os/shared/ids";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import {
  auditedBatch,
  keepEvent,
  outboxedEvent,
  uuidFromHash,
} from "../audit/outbox.ts";
import { appDefaultStores, apps } from "../db/core/schema.ts";
import { appObject } from "../platform/durable-objects.ts";
import { retryLostReply } from "./audited.ts";
import { eraseWriter } from "./index.ts";

// What an App's code remembered goes with its data (GRA-1883, threat
// model on the issue): deleting the App's store or resetting its data
// erases every memory written as `app:<id>` (brain/app-writes.ts), in the
// same step and first, so a step cut off leaves data without memories,
// never memories without data. The Brain's `eraseWriter` records it in
// its ledger, so no restore of an older copy or of an export brings them
// back, and answers the same for the same change, erasing nothing more:
//
// - A store's deletion is one change (`app-store-deleted:<store>`, a
//   store's id is never minted again), erased before core's inventory
//   marks the store deleted (data-stores/deletion.ts), which the store's alarm
//   repeats until it lands: so the deletion never reads as done before
//   the memories are gone.
// - A reset is one change per request. A store holds its input gate
//   across erasure and reset (DataStore.resetData), so an action that
//   sees the new erasure cannot read old rows. Without a store there
//   are no rows to guard and core erases directly.
//
// An action may have read before either change, even if it hasn't yet
// called the Brain. Core captures the writer's last erasure before the
// action runs (invocationFor). The Brain compares it inside each write,
// including retries. A stale call can neither restore erased data nor
// forget a memory a new call wrote.
//
// Archiving (reversible) and removal (a tombstone) both retain data.
// Removing an App does not delete its store or its memories. Deleting
// retained data, including for storeless Apps, needs a separate admin
// operation (eraseRemovedAppData).
//
// One audit event an erasure, by ids and the count it covered, its ID
// from the change and its time the one the Brain recorded, so a repeat
// keeps the same event. What the App remembers afterwards is new, and
// kept: the Brain never closes a writer.

/** Why an App's memories are erased, as its audit event says. */
type Cause = "store_deleted" | "data_reset" | "removed_app_data_erased";

/**
 * Erases every memory App `app`'s code wrote, under `change` (the same on
 * every retry of one deletion or one reset), and keeps its one audit event
 * for `actor`. Throws while the Brain hasn't recorded it: the caller's
 * retry, with the same change, finishes it.
 */
const eraseAppMemories = async (
  env: Env,
  {
    app,
    change,
    actor,
    cause,
  }: { app: AppId; change: string; actor: AuditActor; cause: Cause }
): Promise<void> => {
  const { erasedAt, memories } = await retryLostReply(
    async () =>
      await eraseWriter(env, {
        writer: `app:${appIdSchema.parse(app)}`,
        reason: "deleted",
        change,
      })
  );
  const action = "brain.memory.erased";
  const db = drizzle(env.DB);
  const event = auditEventSchema.parse({
    actor,
    action,
    target: { type: "app", id: app },
    detail: { cause, memories },
    id: uuidFromHash(await sha256Hex(JSON.stringify([action, change]))),
    at: erasedAt.toISOString(),
    source: "core",
  });
  if (cause !== "data_reset") {
    // Deletions have a durable retry with a stable change ID. Neither
    // the inventory nor the App may mark one done before the audit lands.
    await auditedBatch(env, db, [outboxedEvent(db, event)]);
    return;
  }
  await keepEvent(env, db, event);
};

/** One reset, including any retry of its Brain write. */
export const eraseResetMemories = async (
  env: Env,
  app: AppId,
  actor: AuditActor
): Promise<void> => {
  await eraseAppMemories(env, {
    app,
    change: `app-data-reset:${crypto.randomUUID()}`,
    actor,
    cause: "data_reset",
  });
};

/**
 * Erases what the App whose store `store` is remembered, as its deletion
 * by `actor` (data-stores/deletion.ts): one change for the store. Nothing for a
 * store no App holds.
 */
export const eraseDeletedStoresMemories = async (
  env: Env,
  store: StoreId,
  actor: AuditActor
): Promise<void> => {
  // Still the App's while core's inventory hasn't marked the store
  // deleted: a store that replaces it is minted only after that.
  const row = await drizzle(env.DB)
    .select({ app: appDefaultStores.appId, removedAt: apps.removedAt })
    .from(appDefaultStores)
    .leftJoin(apps, eq(apps.id, appDefaultStores.appId))
    .where(eq(appDefaultStores.storeId, store))
    .get();
  if (row === undefined) {
    return;
  }
  const app = appIdSchema.parse(row.app);
  await appObject(env, app).beginStoreErasure(store, row.removedAt !== null);
  await eraseAppMemories(env, {
    app,
    change: `app-store-deleted:${store}`,
    actor,
    cause: "store_deleted",
  });
};

/** A removed App without a live store has one final change, keyed by its ID. */
export const eraseStorelessAppMemories = async (
  env: Env,
  app: AppId,
  actor: AuditActor
): Promise<void> => {
  await eraseAppMemories(env, {
    app,
    change: `removed-app-data-erased:${app}`,
    actor,
    cause: "removed_app_data_erased",
  });
};
