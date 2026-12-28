import { appErrors } from "@grasp-os/shared/apps";
import type { App } from "@grasp-os/shared/apps";
import { actorOf, createAuditEvent } from "@grasp-os/shared/audit";
import { appIdSchema, storeIdSchema } from "@grasp-os/shared/ids";
import type { AppId } from "@grasp-os/shared/ids";
import { errorFields, log } from "@grasp-os/shared/log";
import { isAdmin, requireAdmin, roleErrors } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import { and, eq, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { DrizzleD1Database } from "drizzle-orm/d1";

import { auditedBatch, outboxedEventWithDetailWhere } from "../audit/outbox.ts";
import { actingNow } from "../auth/identity.ts";
import { deleteStore } from "../data-stores/data-stores.ts";
import { inventoriedDeleted } from "../data-stores/deletion.ts";
import {
  appAddresses,
  appDefaultStores,
  appFrameCodes,
  appIntegrations,
  appMembers,
  appWebhookDeliveries,
  appWorkflowBindings,
  apps,
  bindingApprovals,
  permissions,
} from "../db/core/schema.ts";
import { requireStillAdmin, stillAdminSql } from "../organization/admin.ts";
import { withdrawApprovals } from "../packages/approvals.ts";
import { appObject } from "../platform/durable-objects.ts";
import {
  stopsUnsettled,
  stopsUnsettledSql,
} from "../workflows/resource-run-stops.ts";
import { stillBuiltBy } from "./access.ts";
import { appFor } from "./apps.ts";
import { eraseDraft } from "./drafts/erasures.ts";
import { deletePictures } from "./pictures.ts";

// Removing an App (GRA-1120): what the settings page's "Remove app" and the
// Apps sidebar's row menu ask core for. The App goes; what it doesn't own
// stays: its stores and their records (whose owner claim it keeps for
// good, so a store never comes to serve another owner, spec 40.8),
// independently owned workflows, and the releases an admin holds.
//
// A removed App is a tombstone: its row stays, with when it was removed
// and by whom, so the eighteen tables that name it (audit targets,
// receipts, a store's owner claim) stay history; it answers nothing
// (`findApp`, `appsFoundBy`, `stillOpenTo`: `app.not_found`, as an App
// that isn't there), and its ID, random, is never minted again.
//
// Threat model, and how each is closed:
//
// - Removing without the right: only the App's owner, while they build it,
//   or one of the organization's admins, read for this call and held by
//   the write again. A builder who isn't its owner:
//   `app.remove_forbidden`; anyone without a role in it: `app.not_found`.
// - Running work outliving it: it must be archived first (its triggers
//   stopped, its unfinished runs cancelled, status.ts), and is refused
//   while the stops of runs it started are still settling
//   (`app.stops_pending`): checked against the archive the removal read,
//   and again by its write, which lands only over that archive with no
//   stop settling. The cron trigger goes on cancelling a removed App's
//   runs, as any archived App's (`cancelArchivedRuns`).
// - A removed App reached afterwards: every way to an App reads it through
//   `findApp` or the SQL forms beside it, which refuse a removed one; and
//   it is archived, which already serves nobody.
// - A write that read it before its removal and lands after (a grant, a
//   request, a binding, a member, a version, a run, a change to the App
//   itself): refused by the database (migration 0170's triggers), in one
//   place for every writer, now and later, and answered `app.not_found`
//   (`auditedBatch`). Every table naming an App is classified there,
//   refusing or open on purpose (removed-app-guard.test.ts). Only ending
//   things stays open: revoking, deleting, and the cron trigger
//   cancelling its runs.
// - Grants outliving it: in the batch that removes it, the permissions it
//   held, and other Apps' and agents' permissions on its exports, are
//   revoked; its resource bindings revoked; its workflow bindings
//   removed; its members and the integrations added to it by hand gone.
//   Every call path refuses an archived App anyway.
// - Destroying what it doesn't own: no statement here touches a store, a
//   store's owner claim, its default store's row, or a workflow resource.
//   Its releases go only as release retention reaps them: its live
//   version is cleared, and retention keeps only what an admin holds or
//   revoked (apps/versions/release-retention.ts).
// - A race with a restore, or a second removal: the removal writes only
//   over the App still archived, as read (when it was archived), and
//   not removed; the rest of its batch only once that write made it
//   removed. Otherwise nothing is written or recorded, and it is refused:
//   `app.conflict` after a restore, `app.not_found` after another removal.
//   A restore that read it archived before the removal writes only over an
//   App not removed (status.ts), so it is refused in turn, never
//   undoing the removal.
// - Its default store's records stuck: a removed App has no builders, so
//   the organization's admins can delete its default store without reading it
//   (data-stores/data-stores.ts, `managedBy`); the store's owner claim stays.
// - Its versions' pictures outliving it (pictures.ts): deleted once
//   it is removed, best effort; nobody may open it to read them anyway.
// - Held actions waiting for ever: those it made in connect, which nobody
//   can confirm now, are declined as expired, recorded by connect
//   (`connection.action.expired`, reason `app.removed`).
// - Going unrecorded: `app.removed`, naming who and the App, is written in
//   the batch, only if the App was removed by it.

/** That App `app` is removed, when the statement runs. */
const removedSql = (app: string): SQL =>
  sql`EXISTS (SELECT 1 FROM ${apps} WHERE ${apps.id} = ${app} AND ${apps.removedAt} IS NOT NULL)`;

/**
 * The statements that end App `appId`'s grants, bindings, members, addresses and
 * hand-added integrations, each only once the batch's first statement
 * removed it (`removedSql`), for the remover `revoker` names.
 */
const endedWith = (
  db: DrizzleD1Database,
  appId: string,
  revoker: string,
  now: Date
) => {
  const gone = removedSql(appId);
  return [
    db
      .update(permissions)
      .set({ status: "revoked", revokedBy: revoker, revokedAt: now })
      .where(
        and(
          ne(permissions.status, "revoked"),
          or(
            and(
              eq(permissions.subjectType, "app"),
              eq(permissions.subjectId, appId)
            ),
            and(
              eq(permissions.objectType, "app"),
              eq(permissions.objectId, appId)
            )
          ),
          gone
        )
      ),
    db
      .update(bindingApprovals)
      .set({ status: "revoked", revokedBy: revoker, revokedAt: now })
      .where(
        and(
          eq(bindingApprovals.subjectType, "app"),
          eq(bindingApprovals.subjectId, appId),
          eq(bindingApprovals.status, "active"),
          gone
        )
      ),
    db
      .update(appWorkflowBindings)
      .set({ status: "removed", removedBy: revoker, removedAt: now })
      .where(
        and(
          eq(appWorkflowBindings.appId, appId),
          eq(appWorkflowBindings.status, "active"),
          gone
        )
      ),
    db.delete(appMembers).where(and(eq(appMembers.appId, appId), gone)),
    // Its addresses answer nothing from now on (apps/pages/address-route.ts).
    db.delete(appAddresses).where(and(eq(appAddresses.appId, appId), gone)),
    // Nor do the codes handed out to open or enter them.
    db.delete(appFrameCodes).where(and(eq(appFrameCodes.appId, appId), gone)),
    db
      .delete(appIntegrations)
      .where(and(eq(appIntegrations.appId, appId), gone)),
    // Nothing more of it leaves for its webhooks.
    db
      .delete(appWebhookDeliveries)
      .where(
        and(
          eq(appWebhookDeliveries.appId, appId),
          isNull(appWebhookDeliveries.deliveredAt),
          gone
        )
      ),
  ] as const;
};

/**
 * What follows a removal, best effort: its versions' pictures, its held
 * actions, its preview.
 */
const afterRemoval = async (env: Env, appId: AppId): Promise<void> => {
  // Nobody may open it now, so nobody reads them (pictures.ts).
  try {
    await deletePictures(env, appId);
  } catch (error) {
    log.warn("app.pictures_delete_failed", { appId, ...errorFields(error) });
  }
  // Its draft, its preview's test data, which nobody builds any more, and
  // what the preview kept, its builds' code staged for its builders' frames
  // among it (apps/drafts/preview.ts `discard`); the clock's when this fails
  // (apps/drafts/erasures.ts).
  try {
    await eraseDraft(env, "app", appId);
  } catch (error) {
    log.warn("draft.unerased", {
      kind: "app",
      id: appId,
      ...errorFields(error),
    });
  }
  // Its held actions in connect, which nobody can confirm now, go as
  // expired ones do, recorded there. Best effort: confirming one checks
  // its binding, which is revoked, and refuses it all the same.
  try {
    await env.CONNECT.dropForRemovedApp({ appId });
  } catch (error) {
    log.warn("app.held_drop_failed", { appId, ...errorFields(error) });
  }
};

/** The App `input` names, for its owner or an admin to remove. */
const removableApp = async (
  env: Env,
  by: Identity,
  input: unknown
): Promise<App> => {
  // Removing it reads none of its data.
  const found = await appFor(env, by, input, "builder", { managing: true });
  if (found.owner !== by.userId && !isAdmin(by.role)) {
    throw appErrors.create("app.remove_forbidden");
  }
  return found;
};

/**
 * Removes the archived App `input` names, for its owner or an admin of
 * the organization (see the header). Answers nothing.
 */
export const removeApp = async (
  env: Env,
  by: Identity,
  input: unknown
): Promise<void> => {
  const found = await removableApp(env, by, input);
  const db = drizzle(env.DB);
  // When it was archived, read before anything is
  // checked against it: the stops below are this very archive's, and the
  // batch writes only over it, so a restore, new work and another archive
  // meanwhile is a conflict, never a removal whose stops went unchecked.
  const fence = await db
    .select({ at: apps.archivedAt })
    .from(apps)
    .where(eq(apps.id, found.id))
    .get();
  if (fence?.at === null || fence?.at === undefined) {
    throw appErrors.create("app.remove_unarchived");
  }
  if (await stopsUnsettled(env, found.id)) {
    throw appErrors.create("app.stops_pending");
  }
  const now = new Date();
  const actor = actorOf(by);
  const event = createAuditEvent(
    { actor, action: "app.removed", target: { type: "app", id: found.id } },
    "core"
  );
  const [[removed]] = await auditedBatch(env, db, [
    db
      .update(apps)
      .set({
        removedAt: now,
        removedBy: by.userId,
        // Retention reaps its releases, but those an admin holds or revoked.
        currentVersion: null,
        // Its link (own-links.ts) is free for another App: a tombstone
        // opens nothing.
        link: null,
      })
      .where(
        and(
          eq(apps.id, found.id),
          // As `removableApp` decides it, by their rights now.
          stillBuiltBy(env, by, found.id),
          or(eq(apps.ownerId, by.userId), stillAdminSql(env, by)),
          sql`${apps.archivedAt} IS ${fence.at.getTime()}`,
          // And none settling still, read where the removal lands: a stop
          // claimed since the check above waits as one before it did.
          sql`NOT ${stopsUnsettledSql(found.id)}`
        )
      )
      .returning({ id: apps.id }),
    // A rename may have landed since appFor. Record the exact name an
    // admin must confirm to erase the removed App's data.
    outboxedEventWithDetailWhere(
      db,
      event,
      {
        name: sql`(SELECT ${apps.name} FROM ${apps} WHERE ${apps.id} = ${found.id})`,
      },
      sql`changes() > 0`
    ),
    ...endedWith(db, found.id, by.userId, now),
    ...withdrawApprovals(
      db,
      actor,
      { type: "app", id: found.id },
      removedSql(found.id),
      now
    ),
  ]);
  if (removed === undefined) {
    await removableApp(env, await actingNow(env, by), found.id);
    throw appErrors.create("app.conflict");
  }
  await afterRemoval(env, found.id);
};

/**
 * A separate, permanent decision after removal. Never accept a store ID
 * from the caller or open the App. A tombstone cannot be restored or get
 * a new store. A live store must pass the release and receipt checks
 * before erasure. A deleted store covers only the memories the App had
 * then: a tableless version can remember more until removal.
 */
export const eraseRemovedAppData = async (
  env: Env,
  by: Identity,
  input: unknown,
  name: unknown
): Promise<void> => {
  requireAdmin(by);
  const app = appIdSchema.safeParse(input);
  if (!app.success) {
    throw appErrors.create("app.not_found");
  }
  const removed = await drizzle(env.DB)
    .select({ name: apps.name, store: appDefaultStores.storeId })
    .from(apps)
    .leftJoin(appDefaultStores, eq(appDefaultStores.appId, apps.id))
    .where(
      and(
        eq(apps.id, app.data),
        isNotNull(apps.removedAt),
        stillAdminSql(env, by)
      )
    )
    .get();
  if (removed === undefined) {
    await requireStillAdmin(env, by);
    throw appErrors.create("app.not_found");
  }
  if (name !== removed.name) {
    throw appErrors.create("app.erase_name_mismatch");
  }
  const store =
    removed.store === null ? null : storeIdSchema.parse(removed.store);
  if (store !== null && !(await inventoriedDeleted(env, store))) {
    await deleteStore(env, by, store);
  }
  const accepted = await appObject(env, app.data).eraseRemovedMemories(
    { userId: by.userId, staff: by.staff },
    store
  );
  if (!accepted) {
    throw roleErrors.create("role.forbidden");
  }
};
