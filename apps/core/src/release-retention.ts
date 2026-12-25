import { versionErrors } from "@grasp-os/shared/app-releases";
import { actorOf, createAuditEvent } from "@grasp-os/shared/audit";
import type { AuditEntry } from "@grasp-os/shared/audit";
import type { AppId } from "@grasp-os/shared/ids";
import { errorFields, log } from "@grasp-os/shared/log";
import { requireAdmin } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { revocationsOf, tellKept } from "./access-revocations.ts";
import {
  auditedBatch,
  outboxedEventWhere,
  outboxedIfChanged,
} from "./audit-outbox.ts";
import type { Acting } from "./auth/identity.ts";
import { sweptBoth } from "./cleanup.ts";
import type { Swept } from "./cleanup.ts";
import {
  appReleaseStores,
  apps,
  sdkArtifactRefs,
  sdkReleaseManifests,
  sdkReleasePins,
  sdkResourceBindings,
} from "./db/core/schema.ts";
import { requireStillAdmin, stillAdminSql } from "./organization-admin.ts";
import { withdrawUnusedApprovals } from "./packages/approvals.ts";
import { collectArtifacts, sweepArtifacts } from "./sealed-artifacts.ts";

// How long a sealed release stays (spec 16.3), and how it is revoked.
// What could go wrong, and what stops it:
//
// - A release is deleted while something still runs on it, or might: it
//   is kept while it is the App's current version, while an admin's
//   legal hold holds it, and once revoked, for good; and, until its App
//   is removed, while it is one of the App's last `keptReleases` releases
//   and for a day after its seal (a publish under way), or an active
//   connector approval needs its seal to verify reuse. A removed App
//   runs nothing and publishes nothing, so retention reaps the rest of
//   its releases (app-removal.ts). Nothing App code does shortens any of
//   it.
// - A release is referenced again as it goes: the statement that deletes
//   it checks every reference again, and a hold needs the release's row,
//   so one is either placed first and keeps it, or refused.
// - A deleted release's version is made current untested: a version
//   counts as published only while the release its publish tested is
//   stored (apps.ts, `publishedSql`), so it runs again only once published
//   again, sealed anew and tested (app-publish.ts).
// - A revoked release comes back: it is kept for good, so its version can
//   neither be sealed again nor made current (`version.revoked`).
// - Bytes another release shares are deleted with one: releases share
//   artifacts, each referenced by every seal naming it; deleting a release
//   removes only its own seal's references, in the batch that deletes its
//   row, and an artifact goes only in the statement that finds no
//   reference left (sealed-artifacts.ts).
// - Bytes are left behind: a release's artifacts are collected once its
//   row is deleted; what a stopped deletion leaves, the sweep collects
//   (`sweepArtifacts`).
// - A deletion goes unrecorded: each is audited
//   (`app.release.deleted`), in the batch that deletes the row.
// - Replaced package approvals scanned for ever: one no kept release
//   bundles any more is withdrawn in that batch (packages/approvals.ts
//   `withdrawUnusedApprovals`).
// - A release turns out to be dangerous: an admin of the organization
//   revokes it, and it runs no more (`version.revoked`, checked on every
//   load and every authorization of a call, so a call already running
//   commits nothing after it); it is kept, bytes and all, for audit and
//   recovery.
// - A demoted admin's session still revokes or holds: each write checks
//   that they are still an active admin, in its own statement.

/** How many of an App's latest releases are kept. */
export const keptReleases = 10;

/** How long a release is kept after its seal: a publish under way. */
export const sealGraceMs = 24 * 60 * 60_000;

/** The most releases one sweep deletes. */
const sweepBatch = 20;

/** What one release is, for the statements below. */
interface ReleaseKey {
  readonly app: AppId;
  readonly version: number;
}

/** Who acts as an admin here: their session, and how the log names them. */
export type Admin = Identity & Pick<Acting, "actor">;

/**
 * That the release `manifests` names is kept by something at `now`, as
 * SQL over its row (see the header).
 */
const retainedSql = (now: Date): SQL =>
  sql`(
    ${sdkReleaseManifests.revokedAt} IS NOT NULL
    OR EXISTS (SELECT 1 FROM apps WHERE apps.id = ${sdkReleaseManifests.appId}
      AND apps.current_version = ${sdkReleaseManifests.version})
    OR EXISTS (SELECT 1 FROM sdk_release_pins AS holds
      WHERE holds.app_id = ${sdkReleaseManifests.appId}
        AND holds.version = ${sdkReleaseManifests.version})
    OR (NOT EXISTS (SELECT 1 FROM apps WHERE apps.id = ${sdkReleaseManifests.appId}
        AND apps.removed_at IS NOT NULL)
      AND (EXISTS (SELECT 1 FROM binding_approvals AS approval
            WHERE approval.subject_type = 'app' AND approval.kind = 'connector'
              AND approval.status = 'active'
              AND approval.subject_id = ${sdkReleaseManifests.appId}
              AND approval.reviewed_version = ${sdkReleaseManifests.version})
        OR ${sdkReleaseManifests.sealedAt} > ${now.getTime() - sealGraceMs}
        OR (SELECT COUNT(*) FROM sdk_release_manifests AS newer
          WHERE newer.app_id = ${sdkReleaseManifests.appId}
            AND newer.version > ${sdkReleaseManifests.version}) < ${keptReleases}))
  )`;

/** The row of release `key`. */
const releaseWhere = (key: ReleaseKey): SQL | undefined =>
  and(
    eq(sdkReleaseManifests.appId, key.app),
    eq(sdkReleaseManifests.version, key.version)
  );

/** The manifest hash of release `key`, or `version.not_sealed`. */
const manifestHashOf = async (env: Env, key: ReleaseKey): Promise<string> => {
  const [row] = await drizzle(env.DB)
    .select({ hash: sdkReleaseManifests.manifestHash })
    .from(sdkReleaseManifests)
    .where(releaseWhere(key));
  if (row === undefined) {
    throw versionErrors.create("version.not_sealed");
  }
  return row.hash;
};

/** An audit entry of an admin's act on release `key`. */
const releaseEntry = (
  by: Admin,
  action: string,
  key: ReleaseKey,
  detail: Record<string, string | number>
): AuditEntry => ({
  actor: by.actor ?? actorOf(by),
  action,
  target: { type: "app", id: key.app },
  detail: { version: key.version, ...detail },
});

/**
 * Places legal hold `hold` on release `key`, as an admin of the
 * organization: kept until the hold is released, with no expiry anything
 * could shorten. Audited, with why; placing it again changes nothing.
 */
export const placeHold = async (
  env: Env,
  by: Admin,
  key: ReleaseKey,
  hold: string,
  reason: string
): Promise<void> => {
  requireAdmin(by);
  const hash = await manifestHashOf(env, key);
  const db = drizzle(env.DB);
  const [held] = await auditedBatch(env, db, [
    db
      .insert(sdkReleasePins)
      .select(
        db
          .select({
            appId: sdkReleaseManifests.appId,
            version: sdkReleaseManifests.version,
            holderKind: sql<"hold">`'hold'`.as("holder_kind"),
            holderId: sql<string>`${hold}`.as("holder_id"),
            pinnedAt: sql<Date>`${Date.now()}`.as("pinned_at"),
          })
          .from(sdkReleaseManifests)
          .where(and(releaseWhere(key), stillAdminSql(env, by)))
      )
      .onConflictDoNothing()
      .returning({ appId: sdkReleasePins.appId }),
    outboxedIfChanged(
      db,
      releaseEntry(by, "app.release.held", key, {
        hold,
        manifestHash: hash,
        reason: reason.slice(0, 500),
      })
    ),
  ]);
  if (held.length === 0) {
    // Held already, or `by` is no longer an admin: only that refuses.
    await requireStillAdmin(env, by);
  }
};

/** Releases legal hold `hold` on release `key`, as an admin. Audited. */
export const releaseHold = async (
  env: Env,
  by: Admin,
  key: ReleaseKey,
  hold: string
): Promise<void> => {
  requireAdmin(by);
  const db = drizzle(env.DB);
  const [released] = await auditedBatch(env, db, [
    db
      .delete(sdkReleasePins)
      .where(
        and(
          eq(sdkReleasePins.appId, key.app),
          eq(sdkReleasePins.version, key.version),
          eq(sdkReleasePins.holderKind, "hold"),
          eq(sdkReleasePins.holderId, hold),
          stillAdminSql(env, by)
        )
      )
      .returning({ appId: sdkReleasePins.appId }),
    outboxedIfChanged(
      db,
      releaseEntry(by, "app.release.hold_released", key, { hold })
    ),
  ]);
  if (released.length === 0) {
    await requireStillAdmin(env, by);
  }
};

/**
 * Revokes release `key`, as an admin of the organization, with every other
 * release of its App's versions holding the same code and definition, the
 * live one included: each runs no more, from the next load and the next
 * authorization of a call already running (`version.revoked`), and each is
 * kept, bytes and all, audited with its manifest hash and why. One
 * statement revokes them all, chosen by their content as it runs, so one
 * sealed or made live meanwhile is revoked with them; one not sealed yet
 * is refused as it goes live (apps.ts, `contentUnrevokedSql`). The App's
 * open pages are told to look again (access-revocations.ts), so a live
 * query of a build of one ends now, not at the App's next change.
 */
export const revokeRelease = async (
  env: Env,
  by: Admin,
  key: ReleaseKey,
  reason: string
): Promise<void> => {
  requireAdmin(by);
  await manifestHashOf(env, key);
  const db = drizzle(env.DB);
  const at = new Date();
  const alike = sql`SELECT other.version FROM app_versions AS this
    JOIN app_versions AS other ON other.app_id = this.app_id
      AND other.tree = this.tree
      AND other.definition_hash IS this.definition_hash
    WHERE this.app_id = ${key.app} AND this.version = ${key.version}`;
  const unrevoked = and(
    eq(sdkReleaseManifests.appId, key.app),
    isNull(sdkReleaseManifests.revokedAt),
    sql`${sdkReleaseManifests.version} IN (${alike})`
  );
  /** Its event's statement, stored only if this request revoked it. */
  const audit = ({ version, hash }: { version: number; hash: string }) =>
    outboxedEventWhere(
      db,
      createAuditEvent(
        releaseEntry(
          by,
          "app.release.revoked",
          { app: key.app, version },
          { manifestHash: hash, reason: reason.slice(0, 500) }
        ),
        "core"
      ),
      sql`EXISTS (SELECT 1 FROM sdk_release_manifests WHERE app_id = ${key.app}
        AND version = ${version} AND revoked_at = ${at.getTime()})`
    );
  // Those sealed now, audited in the batch that revokes them.
  const expected = await db
    .select({
      version: sdkReleaseManifests.version,
      hash: sdkReleaseManifests.manifestHash,
    })
    .from(sdkReleaseManifests)
    .where(unrevoked);
  const [revoked, kept] = await auditedBatch(env, db, [
    db
      .update(sdkReleaseManifests)
      .set({ revokedAt: at })
      .where(and(unrevoked, stillAdminSql(env, by)))
      .returning({
        version: sdkReleaseManifests.version,
        hash: sdkReleaseManifests.manifestHash,
      }),
    // Only when one was revoked here.
    revocationsOf(
      db,
      eq(apps.id, key.app),
      null,
      sql`EXISTS (SELECT 1 FROM sdk_release_manifests WHERE app_id = ${key.app}
        AND revoked_at = ${at.getTime()})`
    ),
    ...expected.map(audit),
  ]);
  // One sealed between that read and the write, revoked by its content
  // all the same: audited now, from what the write answered.
  const [late, ...later] = revoked.filter(
    ({ version }) => !expected.some((each) => each.version === version)
  );
  if (late !== undefined) {
    await auditedBatch(env, db, [audit(late), ...later.map(audit)]);
  }
  await tellKept(env, kept);
  if (revoked.length === 0) {
    // Revoked already, or `by` is no longer an admin: only that refuses.
    await requireStillAdmin(env, by);
  }
};

/**
 * Deletes release `key` if nothing keeps it at `now`, in the statement
 * that checks it, with its bindings and seal's references, audited
 * in the same batch; then collects the artifacts it named. Whether it was
 * deleted.
 */
const deleteRelease = async (
  env: Env,
  key: ReleaseKey,
  now: Date
): Promise<boolean> => {
  const db = drizzle(env.DB);
  const row = await db
    .select({
      sealId: sdkReleaseManifests.sealId,
      manifestHash: sdkReleaseManifests.manifestHash,
    })
    .from(sdkReleaseManifests)
    .where(releaseWhere(key))
    .get();
  if (row === undefined) {
    return false;
  }
  /** That the release's manifest row is gone: deleted by this batch. */
  const gone = sql`NOT EXISTS (SELECT 1 FROM sdk_release_manifests WHERE app_id = ${key.app} AND version = ${key.version})`;
  const event = createAuditEvent(
    {
      actor: { type: "system" },
      action: "app.release.deleted",
      target: { type: "app", id: key.app },
      detail: { version: key.version, manifestHash: row.manifestHash },
    },
    "core"
  );
  const [deleted, , dropped] = await auditedBatch(env, db, [
    db
      .delete(sdkReleaseManifests)
      .where(
        and(
          releaseWhere(key),
          eq(sdkReleaseManifests.manifestHash, row.manifestHash),
          sql`NOT ${retainedSql(now)}`
        )
      )
      .returning({ appId: sdkReleaseManifests.appId }),
    outboxedEventWhere(db, event, sql`changes() > 0`),
    db
      .delete(sdkArtifactRefs)
      .where(and(sql`${sdkArtifactRefs.seal} IS ${row.sealId}`, gone))
      .returning({ sha256: sdkArtifactRefs.sha256 }),
    db.delete(sdkResourceBindings).where(
      and(
        // The release's own declared bindings: a workflow resource's
        // (workflow-resources.ts) are never an App release's, whose
        // resource is the App.
        eq(sdkResourceBindings.resourceId, key.app),
        eq(sdkResourceBindings.resourceVersion, key.version),
        gone
      )
    ),
    db
      .delete(appReleaseStores)
      .where(
        and(
          eq(appReleaseStores.appId, key.app),
          eq(appReleaseStores.version, key.version),
          gone
        )
      ),
    // A replaced approval of its packages that this was the last kept
    // release of ends with it.
    ...withdrawUnusedApprovals(db, key.app, now),
  ]);
  if (deleted.length === 0) {
    return false;
  }
  // What a failure here leaves, the sweep collects (`sweepArtifacts`).
  await collectArtifacts(
    env,
    dropped.map(({ sha256 }) => sha256)
  );
  return true;
};

/**
 * The retention sweep (see the header), from the clock: deletes the
 * releases nothing keeps, each checked again as it is deleted, with their
 * artifacts, and then the artifacts nothing references.
 */
export const sweepReleases = async (env: Env, now: Date): Promise<Swept> => {
  const due = await drizzle(env.DB)
    .select({
      app: sdkReleaseManifests.appId,
      version: sdkReleaseManifests.version,
    })
    .from(sdkReleaseManifests)
    .where(sql`NOT ${retainedSql(now)}`)
    .limit(sweepBatch);
  let deletedCount = 0;
  for (const { app, version } of due) {
    try {
      // One after the other, each checked again as it is deleted.
      // oxlint-disable-next-line no-await-in-loop -- see above
      const deleted = await deleteRelease(
        env,
        // SAFETY: an App ID, as the seal wrote it.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
        { app: app as AppId, version },
        now
      );
      if (deleted) {
        deletedCount += 1;
        log.info("release.deleted", { app, version });
      }
    } catch (error) {
      log.error("release.delete_failed", {
        app,
        version,
        ...errorFields(error),
      });
    }
  }
  return sweptBoth(
    { done: deletedCount, full: due.length === sweepBatch },
    await sweepArtifacts(env, now)
  );
};
