import { appErrors } from "@grasp-os/shared/apps";
import { actorOf } from "@grasp-os/shared/audit";
import type { AppId } from "@grasp-os/shared/ids";
import { errorFields, log } from "@grasp-os/shared/log";
import { isAdmin } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import { and, eq, isNull, ne, or, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { DrizzleD1Database } from "drizzle-orm/d1";

import { deletePictures } from "./app-pictures.ts";
import { appFor } from "./apps.ts";
import { auditedBatch, outboxedIfChanged } from "./audit-outbox.ts";
import {
  appIntegrations,
  appMembers,
  projectItems,
  appResourceBindings,
  appWebhookDeliveries,
  appWorkflowBindings,
  apps,
  centralDraftTables,
  permissions,
} from "./db/core/schema.ts";
import { eraseDraft } from "./draft-erasures.ts";
import { withdrawnWith } from "./packages/approvals.ts";
import { deletePreviewModules } from "./page-frame.ts";
import { requireNotStaff } from "./sharing.ts";
import {
  stopsUnsettled,
  stopsUnsettledSql,
} from "./workflows/resource-runs.ts";

// Removing an App (GRA-1120): what the settings page's "Remove app" and the
// Apps sidebar's row menu ask core for. The App goes; what it doesn't own
// stays: its stores and their records (whose owner claim it keeps for
// good, so a store never comes to serve another owner, spec 40.8),
// independently owned workflows, and what runs elsewhere still pin.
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
//   or one of the organization's admins, and never Grasp staff (whether a
//   client's App is destroyed is the client's decision), read for this
//   call. A builder who isn't its owner: `role.forbidden`; anyone without
//   a role in it: `app.not_found`.
// - Running work outliving it: it must be archived first (its triggers
//   stopped, its unfinished runs cancelled, app-status.ts), and is refused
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
//   version is cleared, and retention keeps what a live run still pins.
// - A race with a restore, or a second removal: the removal writes only
//   over the App still archived, as read (when it was archived), and
//   not removed; the rest of its batch only once that write made it
//   removed. Otherwise nothing is written or recorded, and it is refused
//   (`app.conflict`). A restore that read it archived before the removal
//   writes only over an App not removed (app-status.ts), so it is refused
//   in turn, never undoing the removal.
// - Its default store's records stuck: a removed App has no builders, so
//   the organization's own admins, never Grasp staff, read, export and
//   delete its default store (data-stores.ts, `managedBy`); the store's
//   owner claim stays.
// - Its versions' pictures outliving it (app-pictures.ts): deleted once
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
 * The statements that end App `appId`'s grants, bindings, members and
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
    // RELEASE WINDOW (contract: the release that drops these tables): a
    // draft a Worker of a release before kept here goes with the App.
    ...centralDraftTables.map((table) =>
      db
        .delete(table)
        .where(
          and(eq(table.subjectKind, "app"), eq(table.subjectId, appId), gone)
        )
    ),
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
      .update(appResourceBindings)
      .set({ status: "revoked", revokedBy: revoker, revokedAt: now })
      .where(
        and(
          eq(appResourceBindings.appId, appId),
          eq(appResourceBindings.status, "active"),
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
    // Out of every project too: a removed App takes no project's room.
    db
      .delete(projectItems)
      .where(
        and(
          eq(projectItems.itemType, "app"),
          eq(projectItems.itemId, appId),
          gone
        )
      ),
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
  // Nobody may open it now, so nobody reads them (app-pictures.ts).
  try {
    await deletePictures(env, appId);
  } catch (error) {
    log.warn("app.pictures_delete_failed", { appId, ...errorFields(error) });
  }
  // Its draft, its preview's test data, which nobody builds any more, and
  // what the preview kept (app-preview.ts `discard`); the clock's when this
  // fails (draft-erasures.ts).
  try {
    await eraseDraft(env, "app", appId);
  } catch (error) {
    log.warn("draft.unerased", {
      kind: "app",
      id: appId,
      ...errorFields(error),
    });
  }
  // Its preview's code, staged for its builders' frames (page-frame.ts).
  try {
    await deletePreviewModules(env, appId);
  } catch (error) {
    log.warn("app.preview_modules_delete_failed", {
      appId,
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

/**
 * Removes the archived App `input` names, for its owner or an admin of
 * the organization, never Grasp staff (see the header). Answers nothing.
 */
export const removeApp = async (
  env: Env,
  by: Identity,
  input: unknown
): Promise<void> => {
  requireNotStaff(by);
  // Removing it reads none of its data.
  const found = await appFor(env, by, input, "builder", { managing: true });
  if (found.owner !== by.userId && !isAdmin(by.role)) {
    throw appErrors.create("app.remove_forbidden");
  }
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
  const [[removed]] = await auditedBatch(env, db, [
    db
      .update(apps)
      .set({
        removedAt: now,
        removedBy: by.userId,
        // Retention reaps its releases, but what a live run still pins.
        currentVersion: null,
        liveLabel: null,
        // Its link (app-own-links.ts) is free for another App: a tombstone
        // opens nothing.
        link: null,
      })
      .where(
        and(
          eq(apps.id, found.id),
          isNull(apps.removedAt),
          sql`${apps.archivedAt} IS ${fence.at.getTime()}`,
          // And none settling still, read where the removal lands: a stop
          // claimed since the check above waits as one before it did.
          sql`NOT ${stopsUnsettledSql(found.id)}`
        )
      )
      .returning({ id: apps.id }),
    outboxedIfChanged(db, {
      actor: actorOf(by),
      action: "app.removed",
      target: { type: "app", id: found.id },
      detail: { name: found.name },
    }),
    ...endedWith(db, found.id, by.userId, now),
    ...withdrawnWith(
      db,
      actorOf(by),
      { type: "app", id: found.id },
      removedSql(found.id),
      now
    ),
  ]);
  if (removed === undefined) {
    throw appErrors.create("app.conflict");
  }
  await afterRemoval(env, found.id);
};
