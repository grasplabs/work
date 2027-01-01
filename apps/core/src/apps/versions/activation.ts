import { versionErrors } from "@grasp-os/shared/app-releases";
import type { App } from "@grasp-os/shared/apps";
import { createAuditEvent } from "@grasp-os/shared/audit";
import { draftErrors } from "@grasp-os/shared/drafts";
import type { AppId } from "@grasp-os/shared/ids";
import type { Identity } from "@grasp-os/shared/rpc";
import { dataErrors } from "@grasp-os/shared/stores";
import { waitUntil } from "cloudflare:workers";
import { and, eq, isNull, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import {
  auditedBatch,
  outboxedEventWhere,
  storedEvent,
} from "../../audit/outbox.ts";
import { actingNow } from "../../auth/identity.ts";
import { liveStoreSql } from "../../data-stores/deletion.ts";
import { appReleaseStores, appVersions, apps } from "../../db/core/schema.ts";
import { retriedBatch } from "../../db/d1.ts";
import { versionMadeCurrent } from "../../permissions/access-revocations.ts";
import { findVersion } from "../../versions/versions.ts";
import {
  toApp,
  findApp,
  appFor,
  editableApp,
  stillEditableSql,
  releaseFunctionsOf,
  contentUnrevokedSql,
  requireVersionContentUnrevoked,
  publishedSql,
  isPublished,
} from "../apps.ts";
import { nextLabel, subjectEntry } from "../drafts/drafts.ts";
import { landedLive, madeLiveStatement } from "../drafts/object-drafts.ts";
import type { MadeLive } from "../drafts/object-drafts.ts";
import {
  boundFunctionsServedSql,
  requireBoundFunctionsServed,
} from "../function-bindings.ts";
import { queuedWebhookDeliveries, sendWebhooksSoon } from "../webhook-queue.ts";
import {
  bindableSql,
  bindingChangeStatements,
  tellBindingChanged,
  versionBindingChanges,
} from "../workflow-bindings.ts";
import { releaseInForceSql, requireInForce } from "./release-in-force.ts";
import { readBackRelease } from "./releases.ts";
import { applyVersionSchema, unfinishedPublish } from "./schema.ts";

/**
 * Holds while `version` of `app` has a sealed release in force
 * (apps/versions/release-in-force.ts), and whose bound store, if any,
 * is neither deleted nor being deleted (data-stores/data-stores.ts), as the
 * statement runs: a deletion marks the store closing first, in a statement of
 * its own that requires no current version to bind it, so of a deletion and
 * an activation of a version bound to the store, one wins.
 */
const runnableReleaseSql = (app: AppId, version: number) =>
  sql`${releaseInForceSql(app, version)}
    AND NOT EXISTS (SELECT 1 FROM app_release_stores AS bound
      WHERE bound.app_id = ${app} AND bound.version = ${version}
        AND NOT ${liveStoreSql(sql`bound.store_id`, Date.now())})`;

/**
 * Refuses `version` of `app` unless it has a sealed release in force
 * (`requireInForce`), on a store that isn't deleted:
 * `data.store_unavailable`.
 */
const requireRunnableRelease = async (
  env: Env,
  app: AppId,
  version: number
): Promise<void> => {
  await requireInForce(env, app, version);
  const goneStore = await drizzle(env.DB)
    .select({ store: appReleaseStores.storeId })
    .from(appReleaseStores)
    .where(
      and(
        eq(appReleaseStores.appId, app),
        eq(appReleaseStores.version, version),
        sql`NOT ${liveStoreSql(sql`${appReleaseStores.storeId}`, Date.now())}`
      )
    )
    .get();
  if (goneStore !== undefined) {
    throw dataErrors.create("data.store_unavailable");
  }
};

/**
 * What making `version` of `app` live over `previous` tells besides,
 * with the change (the audit event `eventId`) or not at all: its first
 * live version opens the App to the people it is shared with, which its
 * webhooks are told.
 */
const firstLive = (
  db: ReturnType<typeof drizzle<Record<string, never>, D1Database>>,
  {
    app,
    version,
    previous,
  }: { app: AppId; version: number; previous: number | null },
  eventId: string
) =>
  previous === null
    ? queuedWebhookDeliveries(
        db,
        {
          app,
          event: "published",
          dedupe: `published:${eventId}`,
          version,
        },
        storedEvent(eventId)
      )
    : [];

/** Whether a switch binds or unbinds anything (workflow-bindings.ts). */
const rebound = ({
  changes,
  removals,
}: {
  readonly changes: readonly unknown[];
  readonly removals: readonly unknown[];
}): boolean => changes.length > 0 || removals.length > 0;

/**
 * Makes a published version the one that runs, live (apps/versions/publish.ts):
 * the App's draft just published, or the version an App made from a
 * blueprint has before it ever went live. Only over `basedOn`, the version current when its publish began
 * (null for none), and only while the version is still published and
 * whoever publishes still builds the App, in the statement that makes it
 * current: they may have been let in long before, as building and testing
 * takes minutes, so their role and teams are read again first (`actingNow`). A
 * version runs only from its release, read back from storage here first, every
 * byte checked, so a publish never switches to bytes changed since they were
 * sealed. Its tests ran as it was published, never again here. It takes its
 * label (`nextLabel`) as it goes live, in the batch that makes it live, and one
 * that was live before is refused (`draft.invalid`): a version goes live once.
 * Its first live version opens the App to everyone it is shared with. That
 * batch records `made`, who made it live and from which revision of the draft
 * (apps/drafts/object-drafts.ts, `madeLiveStatement`), audited as
 * `version.published`; one whose answer was lost is answered as live once it
 * landed (`landedLive`). What an admin granted the App stays granted, whichever
 * version runs: only new access waits for an admin, asked for as the version
 * declares it.
 */
export const activateVersion = async (
  env: Env,
  publisher: Identity,
  app: unknown,
  version: unknown,
  basedOn: number | null,
  made: MadeLive | null
): Promise<App> => {
  const by = await actingNow(env, publisher);
  const found = await appFor(env, by, app, "builder");
  const appId = found.id;
  const row = await findVersion(env, appId, version);
  const { version: number } = row;
  if (found.currentVersion === number) {
    return found;
  }
  // A version goes live once, as it is published: one live before never
  // again, as nothing but a publish makes a version live.
  if (row.label !== null) {
    throw draftErrors.create("draft.invalid");
  }
  // Published over the version current then: any other since is a change
  // its publish never saw.
  if (found.currentVersion !== basedOn) {
    throw draftErrors.create("draft.conflict");
  }
  if (!(await isPublished(env, appId, number))) {
    throw versionErrors.create("version.unpublished");
  }
  // Nothing makes a version current unsealed or revoked: checked here for
  // a clear refusal, and again as the version is made current, so neither
  // a revocation nor the retention sweep's deletion lands in between.
  await requireRunnableRelease(env, appId, number);
  await requireVersionContentUnrevoked(env, appId, number);
  const release = await readBackRelease(env, appId, number);
  const previous = found.currentVersion;
  // No workflow bound to one of the App's functions loses it, or finds it
  // changed so its calls no longer fit (function-bindings.ts).
  const functionIds = await releaseFunctionsOf(env, release);
  const served = await requireBoundFunctionsServed(
    env,
    appId,
    previous,
    release,
    functionIds
  );
  // What the version binds of its workflows, as its release sealed it,
  // checked now and bound in the same batch (workflow-bindings.ts).
  const bindingsOf = async () =>
    await versionBindingChanges(env, await actingNow(env, by), found, release);
  // Last before the batch, after every gate above, so no refused gate
  // leaves the store changed: the version's schema applied to its store,
  // its migrations with it, all or nothing (apps/versions/schema.ts). The store
  // and D1 share no transaction: the store's state is read first, D1's current
  // version after it (still `previous`, or `draft.conflict`), and the store
  // takes the schema only over the state read, so of two publishes at once
  // one goes on, whatever their hashes and however long a migration ran;
  // the batch is retried here if it fails, and a version found current
  // after all is answered as such. A batch that doesn't make it current
  // puts the current version's schema back, or clears a first publish's,
  // or, where it can't, says so (`unfinishedPublish`).
  const applied = await applyVersionSchema(env, by, release, previous, {
    // Whether they still build the App is asked here alone: once the store
    // has changed, the batch below holds it, so a source of the App's that
    // can't be read just then leaves no publish unfinished.
    admit: async () => {
      await editableApp(env, await actingNow(env, by), appId);
      await bindingsOf();
    },
  });
  // Again, as roles may have changed while its schema applied.
  let rebinding: Awaited<ReturnType<typeof bindingsOf>>;
  try {
    rebinding = await bindingsOf();
  } catch (error) {
    if (applied !== null) {
      await unfinishedPublish(env, by, appId, number, applied.appliedAt);
    }
    throw error;
  }
  // Its label, taken only by the batch below that makes it live.
  const label = await nextLabel(env, { kind: "app", id: appId }, new Date());
  const event = createAuditEvent(
    subjectEntry(
      by,
      "version.published",
      { kind: "app", id: appId },
      {
        version: number,
        label,
        previous,
        // What its schema did to the store, counted; each change by name is
        // the store's own entry (data-stores/host.ts, `app.data.*`).
        ...(applied === null
          ? {}
          : {
              schemaHash: applied.schemaHash,
              schemaChanged: applied.changed,
              tablesRenamed: applied.changes.renamedTables.length,
              fieldsRenamed: applied.changes.renamedFields.length,
              tablesMigrated: applied.changes.migratedTables.length,
              tablesKept: applied.changes.keptTables.length,
              fieldsKept: applied.changes.keptFields.length,
              fieldsFilled: applied.changes.filledFields.length,
              recordsRewritten: applied.records,
            }),
      }
    ),
    "core"
  );
  const db = drizzle(env.DB);
  // Only over the current version read above, so the event's `previous`
  // is the version this replaced. The event is stored only if this batch
  // made it current, and what follows it only then.
  const batch = async () =>
    await retriedBatch(
      async () =>
        await auditedBatch(env, db, [
          db
            .update(apps)
            .set({ currentVersion: number })
            .where(
              and(
                eq(apps.id, appId),
                sql`${apps.currentVersion} IS ${previous}`,
                // Archived since `editableApp` let it in: read-only now,
                // and only by one who still builds it.
                stillEditableSql(env, appId, by),
                runnableReleaseSql(appId, number),
                // What a release revoked since its build held, too.
                contentUnrevokedSql(appId, number),
                publishedSql(appId, number),
                // Never live before: the label taken below is its own.
                sql`(SELECT ${appVersions.label} FROM ${appVersions} WHERE ${appVersions.appId} = ${appId} AND ${appVersions.version} = ${number}) IS NULL`,
                // A workflow granted a function since it was checked.
                boundFunctionsServedSql(appId, served),
                // A workflow it binds deleted, or made live at another
                // version, since it was checked.
                bindableSql(appId, rebinding)
              )
            )
            .returning(),
          outboxedEventWhere(db, event, sql`changes() > 0`),
          db
            .update(appVersions)
            .set({ label })
            .where(
              and(
                eq(appVersions.appId, appId),
                eq(appVersions.version, number),
                isNull(appVersions.label),
                storedEvent(event.id)
              )
            ),
          ...(made === null
            ? []
            : [
                madeLiveStatement(env, "app", appId, {
                  version: number,
                  made,
                  live: storedEvent(event.id),
                }),
              ]),
          // Its workflows bound with it, or not at all.
          ...bindingChangeStatements(
            env,
            by,
            { app: appId, appVersion: number, switchId: event.id },
            rebinding,
            storedEvent(event.id)
          ),
          // Its webhooks told of the version, with the change or not at all.
          ...queuedWebhookDeliveries(
            db,
            {
              app: appId,
              event: "changed",
              dedupe: `changed:${event.id}`,
              version: number,
            },
            storedEvent(event.id)
          ),
          ...firstLive(db, { app: appId, version: number, previous }, event.id),
        ])
    );
  const [[changed]] = await batch().catch(async (error: unknown) => {
    if (applied !== null) {
      await unfinishedPublish(env, by, appId, number, applied.appliedAt);
    }
    throw error;
  });
  if (!changed) {
    // Only this call's batch stores its event, and only if it made the
    // version current: an earlier try committed and its answer was lost
    // when its event is found, or, once the outbox drained it, the
    // version is current with this publish's revision (`landedLive`), as
    // a workflow's is. Read as it is now, archived since or not. The
    // version current by someone else's hand (or over changed triggers)
    // is a conflict, even if it is this version.
    if (
      await landedLive(env, "app", appId, {
        version: number,
        made,
        eventId: event.id,
      })
    ) {
      // The try whose answer was lost may have told no page either.
      if (rebound(rebinding)) {
        waitUntil(tellBindingChanged(env, appId));
      }
      waitUntil(versionMadeCurrent(env, appId));
      sendWebhooksSoon(env);
      const [current, recorded] = await Promise.all([
        findApp(env, appId),
        db
          .select({ label: appVersions.label })
          .from(appVersions)
          .where(
            and(eq(appVersions.appId, appId), eq(appVersions.version, number))
          )
          .get(),
      ]);
      // Carry this version's own label even if a newer version went live
      // before the outbox drained.
      return { ...current, liveLabel: recorded?.label ?? label };
    }
    if (applied !== null) {
      await unfinishedPublish(env, by, appId, number, applied.appliedAt);
    }
    // Archived, or their role taken away, since it was read.
    await editableApp(env, await actingNow(env, by), appId);
    // Revoked or deleted since it was checked: refused as such, its own
    // release or another holding the same.
    await requireRunnableRelease(env, appId, number);
    await requireVersionContentUnrevoked(env, appId, number);
    // Unpublished since it was checked: its release deleted by the sweep.
    if (!(await isPublished(env, appId, number))) {
      throw versionErrors.create("version.unpublished");
    }
    // A workflow bound since to a function it doesn't serve: named.
    await requireBoundFunctionsServed(
      env,
      appId,
      previous,
      release,
      functionIds
    );
    // A workflow it binds deleted, or no longer the person's to bind.
    await bindingsOf();
    // What is left is a conflict: the base moved.
    throw draftErrors.create("draft.conflict");
  }
  if (rebound(rebinding)) {
    waitUntil(tellBindingChanged(env, appId));
  }
  // The pages open on the App hear of it (spec 11.5): their pages show
  // a new version ready, and switch to it (apps/pages/rpc.ts, `watchVersion`).
  waitUntil(versionMadeCurrent(env, appId));
  // And its webhooks, whose deliveries the batch queued.
  sendWebhooksSoon(env);
  // Its label, taken in the same batch, after this row was returned.
  return toApp({ ...changed, liveLabel: label });
};
