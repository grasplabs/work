import { manifestText } from "@grasp-os/runtime/host";
import { appErrors } from "@grasp-os/shared/apps";
import type { App } from "@grasp-os/shared/apps";
import { actorOf } from "@grasp-os/shared/audit";
import { draftErrors } from "@grasp-os/shared/drafts";
import { isExpectedError } from "@grasp-os/shared/errors";
import { appIdSchema } from "@grasp-os/shared/ids";
import type { AppId } from "@grasp-os/shared/ids";
import { errorFields, log } from "@grasp-os/shared/log";
import { requireAdmin } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import { migrationErrors } from "@grasp-os/shared/stores";

import { appendAuditEvent } from "../../audit/outbox.ts";
import {
  liveStoreOf,
  openStore,
  resetAppStore,
} from "../../data-stores/data-stores.ts";
import { publishSettleMs } from "../../data-stores/host.ts";
import type { AppliedSchema, SchemaApply } from "../../data-stores/host.ts";
import { requireStillAdmin } from "../../organization/admin.ts";
import { changeEntry, editableApp, findApp, releaseIdsOf } from "../apps.ts";
import { runMigrations } from "./migration-run.ts";
import type { Release } from "./releases.ts";

// A version's schema applied to its App's store as the version is made
// current by a publish (apps/apps.ts, `activateVersion`): the
// one step that changes what the store holds. Its migrations, those from
// the schema the store holds, run first, once, their output staged in the
// store (migration-run.ts); then the store diffs the version's schema
// against what it holds, by the stable IDs of the version's own
// definition (apps/apps.ts), and applies it with that output in one transaction
// (data-stores/host.ts, `applySchema`). A failure anywhere changes nothing.
//
// What can go wrong, and how each is closed:
//
// - A migration fails midway, or the store refuses the change: nothing
//   staged is applied, the store keeps the schema it held, and the version
//   isn't made current (the caller's batch runs only after this).
// - A schema another publish applied before this one began, its version
//   not current in core: one whose publish stopped between its apply and
//   its batch, or is making it current just now. The store goes over it
//   only once it stood its settle window as this publish began
//   (data-stores/host.ts, `publishSettleMs`), the one case timing decides.
// - Two publishes at once: the store's state is read as the migration
//   begins (`beginMigration`), core's current version after it, which must
//   still be the publish's base (`draft.conflict`), and the store applies
//   the schema only over the state read (`onlyIfAppliedAt`): one applied
//   since, by any version and with any hash, refuses it (`migration.busy`),
//   however long its migration ran. So of two over one base, the second
//   is refused while the first makes its version current, and no
//   migration's output reaches records another version made live.
// - A record changes while its migration runs: each output is applied
//   only at the revision it was read at, in the transaction, so the
//   change refuses (`migration.busy`) rather than lose the write.
// - Core's batch fails after the store took the schema (a D1 error, a
//   lost compare-and-set, an archive): the store would hold a version
//   that isn't current, and refuse the current one's reads and writes
//   (`migration.not_current`). So a failed batch puts the current
//   version's schema back at once (`unfinishedPublish`, only over what it
//   applied, so nothing else's publish is in the way); on an App's first
//   publish, with no version current, the store's schema is cleared, while
//   it holds no records. Where it can't (the version migrated or narrowed
//   a field), or the publish stopped before it could, the publish is
//   unfinished: refused loudly and audited, and the store's refusal names
//   the version it holds. Publishing the same changes again finishes it,
//   as a new version (or that version restored from History and
//   published, once its draft was discarded): once the stranded schema
//   has stood its settle window (data-stores/host.ts, `publishSettleMs`), the
//   store takes the new version's schema over it, the same one.
// - An older version restored and published after a schema change: its
//   schema is applied like any other. Fields and tables it leaves out keep
//   their values, so a later version that has them again finds them.
// - The IDs aren't the ones the release was sealed with: they come from
//   the version's definition, immutable and read back by its hash, which
//   must be the hash the release names (`definitionHash`); and its
//   schema is generated from the very definition its IDs come from.

/**
 * The change applying `release`'s schema over version `basedOn`, for
 * `by`: its schema, its IDs from the version's own definition, and its
 * answers; no migration.
 */
const schemaApplyOf = async (
  env: Env,
  by: Identity,
  release: Release,
  basedOn: number | null
): Promise<SchemaApply> => {
  const app = appIdSchema.parse(release.manifest.resourceId);
  const version = release.manifest.resourceVersion;
  return {
    manifest: manifestText(release.app.schema),
    ids: await releaseIdsOf(env, release),
    answers: (release.app.answers ?? []).map((answer) => ({ ...answer })),
    actor: actorOf(by),
    version: { app, number: version, basedOn },
  };
};

/**
 * Applies the schema of `release` (a version's, read back from storage,
 * every byte checked) to its store for `by`, over the version current as
 * the publish began (`basedOn`): the store's state read, the version
 * current in D1 read after it, its migrations run, then the change
 * applied only over the state read (see the header). Refused with
 * `draft.conflict` once D1's current version is no longer `basedOn`.
 * `admit` throws once the change may no longer be made: asked last, just
 * before the store changes, as migrations may run for minutes.
 * Putting the current version's schema back over what a publish of
 * `basedOn` applied at `appliedAt` (`unfinishedPublish`): refused at once
 * once the store holds anything else (`migration.busy`), and only while
 * `release`'s version is still current in D1. A version with no tables
 * binds no store, yet its schema (none) is applied to the App's store all
 * the same, so the store's version is always the current one's and its
 * tables are kept. Null for an App without a store.
 */
export const applyVersionSchema = async (
  env: Env,
  by: Identity,
  release: Release,
  basedOn: number | null,
  {
    appliedAt,
    admit,
  }: { appliedAt?: number; admit?: () => Promise<unknown> } = {}
): Promise<AppliedSchema | null> => {
  const app = appIdSchema.parse(release.manifest.resourceId);
  const storeId = release.store?.storeId ?? (await liveStoreOf(env, app));
  if (storeId === null) {
    return null;
  }
  const change = await schemaApplyOf(env, by, release, basedOn);
  const store = await openStore(env, storeId);
  const state = await store.schemaState(change.version);
  if (appliedAt !== undefined && state.appliedAt !== appliedAt) {
    throw migrationErrors.create("migration.busy");
  }
  // Read after the store's state, so a version made current before that
  // state was read is seen here, and one made current after it applied
  // its schema after it too, which the apply below won't go over.
  const { currentVersion } = await findApp(env, app);
  if (
    currentVersion !==
    (appliedAt === undefined ? basedOn : release.manifest.resourceVersion)
  ) {
    throw draftErrors.create("draft.conflict");
  }
  const hasDueMigration =
    state.schemaHash !== null &&
    Object.values(release.app.migrations).some(
      ({ fromSchema }) => fromSchema === state.schemaHash
    );
  if (!hasDueMigration) {
    await admit?.();
    return await store.applySchema({
      ...change,
      onlyIfAppliedAt: state.appliedAt,
    });
  }
  const started = await store.beginMigration(change.version);
  if (started.appliedAt !== state.appliedAt) {
    throw migrationErrors.create("migration.busy");
  }
  const migration = await runMigrations(
    env,
    store,
    release,
    change.ids,
    started
  );
  await admit?.();
  return await store.applySchema({
    ...change,
    onlyIfAppliedAt: started.appliedAt,
    ...(migration === undefined ? {} : { migration }),
  });
};

/**
 * Audits a publish left unfinished (`unfinishedPublish`), straight to the
 * log: core's database may be what failed it.
 */
const recordUnfinished = async (
  env: Env,
  by: Identity,
  app: AppId,
  detail: { version: number; current: number | null; code: string }
): Promise<void> => {
  try {
    await appendAuditEvent(
      env,
      changeEntry(by, "app.version.unfinished", app, detail)
    );
  } catch (error) {
    log.error("app.publish_unfinished_unrecorded", {
      app,
      ...detail,
      current: detail.current ?? undefined,
      ...errorFields(error),
    });
  }
};

/**
 * Clears the schema the first publish of version `version` of App `app`
 * applied at `appliedAt` from its store (data-stores/host.ts, `clearSchema`):
 * only while nothing was applied since and the store holds no records.
 */
const clearFirstSchema = async (
  env: Env,
  by: Identity,
  app: AppId,
  version: number,
  appliedAt: number
): Promise<void> => {
  const storeId = await liveStoreOf(env, app);
  if (storeId === null) {
    return;
  }
  const store = await openStore(env, storeId);
  await store.clearSchema({
    actor: actorOf(by),
    version: { app, number: version },
    appliedAt,
  });
};

/**
 * After core's batch failed to make version `version` of App `app`
 * current (`activateVersion`: its batch failed or changed nothing), once its
 * schema was applied: puts the schema of the version current in D1 back
 * on the store, over `version` (see the header), so the current version
 * goes on as it did; with none current, clears the schema, so the App's
 * next publish starts from an empty store again. Where the store can't
 * take it back (`version` migrated or narrowed a field the current
 * version's schema can't hold again, or, with none current, the store
 * holds records or another publish applied since), the store stays on
 * what it holds: refused loudly (`app.publish_unfinished`, audited as
 * `app.version.unfinished`), and publishing the same changes again
 * finishes it, once the store's settle window passed (see the header).
 * Putting a schema back goes only while the store holds what this publish
 * applied at `appliedAt`: another publish of the same version that
 * applied it again since answers for the store, and nothing is put back
 * under it. The store and D1 share no transaction, so such a publish
 * can't be made impossible: only seen.
 */
export const unfinishedPublish = async (
  env: Env,
  by: Identity,
  app: AppId,
  version: number,
  appliedAt: number
): Promise<void> => {
  const { currentVersion } = await findApp(env, app);
  if (currentVersion === version) {
    return;
  }
  try {
    if (currentVersion === null) {
      await clearFirstSchema(env, by, app, version, appliedAt);
      return;
    }
    // Imported here, not at the top: releases reach back into apps/apps.ts.
    const { readBackRelease } = await import("./releases.ts");
    await applyVersionSchema(
      env,
      by,
      await readBackRelease(env, app, currentVersion),
      version,
      { appliedAt }
    );
    return;
  } catch (error) {
    // Another publish of the version applied it again since: it answers
    // for the store, and makes the version current or puts it back.
    if (
      currentVersion !== null &&
      isExpectedError(error) &&
      error.code === "migration.busy"
    ) {
      return;
    }
    log.error("app.publish_unfinished", {
      app,
      version,
      current: currentVersion ?? undefined,
      ...errorFields(error),
    });
    await recordUnfinished(env, by, app, {
      version,
      current: currentVersion,
      code: isExpectedError(error) ? error.code : "internal.unexpected",
    });
  }
  throw appErrors.create("app.publish_unfinished", { version });
};

/**
 * Resets App `app`'s data for `by` and applies its current version's
 * schema to the empty store, in the store's one transaction
 * (data-stores/data-stores.ts, `resetAppStore`; data-stores/host.ts,
 * `resetData`): a schema that can't be applied leaves the data as it was, so
 * the App is never left without one. The store's state is read first, then the
 * version current, and the reset goes only over that state: a publish that
 * applied its schema since refuses it (`migration.busy`), however long
 * the reset took. Audited there, with how many records each table held.
 */
const resetWith = async (env: Env, by: Identity, found: App): Promise<void> => {
  const storeId = await liveStoreOf(env, found.id);
  // Read the store's state without clearing any active migration's staged
  // rows, then read core's current version after it.
  const store = storeId === null ? null : await openStore(env, storeId);
  const read = await store?.schemaState();
  const { currentVersion } = await findApp(env, found.id);
  // Refuse an unsettled publish before reading the release or erasing
  // memories: another version applied less than `publishSettleMs` ago may
  // still be committing to D1.
  if (
    read !== undefined &&
    read.schemaVersion !== null &&
    read.schemaVersion !== currentVersion &&
    Date.now() - (read.appliedAt ?? 0) < publishSettleMs
  ) {
    throw migrationErrors.create("migration.busy");
  }
  // Imported here, not at the top: releases reach back into apps/apps.ts.
  const { readBackRelease } = await import("./releases.ts");
  // A version with no tables applies its schema (none) all the same,
  // so the reset goes only over the version current as it was read.
  const apply =
    currentVersion === null
      ? undefined
      : await schemaApplyOf(
          env,
          by,
          await readBackRelease(env, found.id, currentVersion),
          currentVersion
        );
  // Read again right before it: one demoted meanwhile erases nothing.
  await requireStillAdmin(env, by);
  await resetAppStore(env, by, found.id, {
    store: storeId,
    ...(apply === undefined ? {} : { apply }),
    ...(read === undefined ? {} : { onlyIfAppliedAt: read.appliedAt }),
  });
};

/**
 * Resets every record of App `app` for good, for one of the
 * organization's admins, never a builder: whether a client's data goes
 * is the client's decision, and a removal otherwise
 * keeps its history. Confirmed by the App's `name` exactly as it stands
 * now, checked here (`app.reset_name_mismatch`).
 */
export const resetAppData = async (
  env: Env,
  by: Identity,
  app: unknown,
  name: unknown
): Promise<void> => {
  requireAdmin(by);
  // Resetting its data reads none of it.
  const found = await editableApp(env, by, app, { managing: true });
  if (typeof name !== "string" || name !== found.name) {
    throw appErrors.create("app.reset_name_mismatch");
  }
  await resetWith(env, by, found);
};
