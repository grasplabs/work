/**
 * The restore point, then the release's D1 migrations and model files.
 */
import type { ReleaseManifest } from "@grasp-os/shared/release";

import { findD1Database } from "../../cloudflare/accounts.ts";
import { d1Bookmark } from "../../cloudflare/d1-bookmark.ts";
import { appliedMigrationNames } from "../../cloudflare/workers.ts";
import {
  databaseMigrations,
  migrateDatabases,
} from "../../deploy/migrations.ts";
import { modelsBucketOf, syncModelFiles } from "../../deploy/model-files.ts";
import type { ModelFilesSynced } from "../../deploy/model-files.ts";
import { importedManifest, isRetiredFormat } from "../../deploy/release.ts";
import { InventoryError, resourceRoles } from "../inventory.ts";
import type { ClientResource } from "../inventory.ts";
import { assertHolds, progressNow, recordProgress, recordStep } from "./run.ts";
import type { Loaded, ProvisionContext } from "./run.ts";
import { runsWhole } from "./start.ts";
import { ProvisionOperationError } from "./state.ts";

/**
 * The ids of the databases the release names, by its names, each checked
 * against what the provider reports under its recorded name first: an id
 * that isn't the client's own database (recorded wrongly, or since
 * replaced) or one gone from the account stops the operation before
 * anything binds or migrates it. A database the inventory still holds
 * that the release doesn't name is neither bound nor migrated by it, so
 * it isn't looked up: once no release names it, a person may delete it.
 */
const observedDatabases = async (
  context: ProvisionContext,
  loaded: Loaded,
  inventory: readonly ClientResource[]
): Promise<Map<string, string>> => {
  const named = new Set(resourceRoles(loaded.manifest).map(({ role }) => role));
  const databases = new Map<string, string>();
  for (const row of inventory) {
    if (
      row.kind !== "d1_database" ||
      row.lifecycle !== "allocated" ||
      !named.has(row.role)
    ) {
      continue;
    }
    // oxlint-disable-next-line no-await-in-loop -- a few databases
    const found = await findD1Database(
      context.api,
      loaded.accountId,
      row.physicalName
    );
    // Never made again: a new database would be empty.
    if (found === undefined) {
      throw new InventoryError(
        "foreign_resource",
        `${loaded.held.clientId}'s ${row.role}, ${row.physicalName}, is missing from its account`
      );
    }
    if (row.providerId === null || found.uuid !== row.providerId) {
      throw new InventoryError(
        "foreign_resource",
        `${loaded.held.clientId}'s ${row.role}: ${row.physicalName} is another database than the one recorded`
      );
    }
    databases.set(row.role.slice("d1:".length), row.providerId);
  }
  return databases;
};

/**
 * Step 3: a restore point of each database the release migrates and that
 * lacks one of its migrations, before any migration runs: its D1 Time
 * Travel bookmark now (src/cloudflare/d1-bookmark.ts), kept in `progress`
 * by database (`bookmarks`) with the change and release it was taken
 * before. One kept for this change already stands: a retry after a
 * migration partly ran keeps the one from before it; a take-back is a
 * change of its own (src/hosting/offboarding.ts), so it takes its own. A
 * client that has never been live (`hasBeenLive`), and a database with no
 * migration recorded yet, have nothing to keep: neither has served
 * anyone. Cloudflare giving
 * none stops the step (`snapshot_unavailable`), and so the migrations
 * after it. It is for a person to restore data with, never the admin:
 * migrations are never undone.
 */
export const snapshot = async (
  context: ProvisionContext,
  loaded: Loaded,
  inventory: readonly ClientResource[]
): Promise<void> => {
  const { api, db } = context;
  const { operation } = loaded;
  // Never live, it has served nobody: nothing to keep.
  const databases = loaded.client.unpublished
    ? new Map<string, string>()
    : await observedDatabases(context, loaded, inventory);
  const progress = await progressNow(db, operation.id);
  for (const [name, files] of databaseMigrations(loaded.manifest)) {
    const id = databases.get(name);
    // None looked up, or one the inventory lacks, which the migration
    // step refuses.
    if (
      id === undefined ||
      progress.bookmarks[name]?.change === operation.change
    ) {
      continue;
    }
    // oxlint-disable-next-line no-await-in-loop -- a few databases
    const applied = await appliedMigrationNames(api, loaded.accountId, id);
    if (applied.size === 0 || files.every((file) => applied.has(file.name))) {
      continue;
    }
    // oxlint-disable-next-line no-await-in-loop -- a few databases
    const bookmark = await d1Bookmark(api, loaded.accountId, id);
    if (bookmark === undefined) {
      throw new ProvisionOperationError(
        "snapshot_unavailable",
        `Cloudflare gave no Time Travel bookmark of ${loaded.held.clientId}'s ${name}`
      );
    }
    progress.bookmarks = {
      ...progress.bookmarks,
      [name]: {
        bookmark,
        change: operation.change,
        release: operation.releaseId,
        at: (context.now?.() ?? new Date()).toISOString(),
      },
    };
    // oxlint-disable-next-line no-await-in-loop -- kept before the next
    await recordProgress(db, loaded, progress);
  }
  // Every one kept for this change, an earlier attempt's too, and the
  // bookmarks themselves: the audit log outlives the progress.
  const kept = Object.entries(progress.bookmarks).filter(
    ([, point]) => point.change === operation.change
  );
  await recordStep(db, loaded, "snapshot", {
    bookmarks: kept.length,
    ...Object.fromEntries(
      kept.map(([name, { bookmark }]) => [`bookmark:${name}`, bookmark])
    ),
  });
};

/**
 * What the release before `loaded.operation`'s names of model files, for
 * the sync to keep (`syncModelFiles`): none before a first release. One
 * of a retired format (`release_format_retired`) keeps nothing once the
 * client was seen running the operation's release whole (`runsWhole`):
 * nothing runs it, and nothing rolls back to it. Until then it may still
 * be live (a release under way, split, or checked by a deployer that
 * still read it), so nothing there is removed (`unread`). A changed one
 * is still refused.
 */
const previousModels = async (
  context: ProvisionContext,
  { operation, manifest, held }: Loaded
): Promise<ReleaseManifest | null | "unread"> => {
  const before = operation.previousReleaseId;
  if (before === null) {
    return null;
  }
  try {
    return await importedManifest(context.db, context.store, before);
  } catch (error) {
    if (!isRetiredFormat(error)) {
      throw error;
    }
    return (await runsWhole(context.db, held.clientId, manifest, operation))
      ? null
      : "unread";
  }
};

/**
 * Step 3's other half: the model files the release names, in the client's
 * models bucket before core goes live (src/deploy/model-files.ts), and
 * every other model file there removed unless the release running before
 * (what a failed rollout restores) names it.
 */
const syncClientModelFiles = async (
  context: ProvisionContext,
  loaded: Loaded,
  inventory: readonly ClientResource[]
): Promise<ModelFilesSynced> => {
  const { manifest, held } = loaded;
  const bucketName = modelsBucketOf(manifest);
  if (bucketName === undefined) {
    return { copied: 0, removed: 0 };
  }
  const row = inventory.find(
    (resource) =>
      resource.kind === "r2_bucket" &&
      resource.role === `r2:${bucketName}` &&
      resource.lifecycle === "allocated"
  );
  if (row === undefined) {
    throw new InventoryError(
      "resource_missing",
      `${held.clientId} has no ${bucketName} in its inventory`
    );
  }
  const previous = await previousModels(context, loaded);
  return await syncModelFiles(
    context,
    {
      accountId: loaded.accountId,
      name: row.physicalName,
      jurisdiction: row.jurisdiction,
    },
    { manifest, previous },
    async () => {
      await assertHolds(context.db, held);
    }
  );
};

/**
 * Step 4: the release's D1 migrations, on the client's own databases, its
 * release recorded as theirs first (`databasesAt`): a migration whose
 * answer is lost, or one of several that fails, may have run.
 */
export const migrate = async (
  context: ProvisionContext,
  loaded: Loaded,
  inventory: readonly ClientResource[]
): Promise<void> => {
  const databases = await observedDatabases(context, loaded, inventory);
  await assertHolds(context.db, loaded.held);
  const progress = await progressNow(context.db, loaded.operation.id);
  if (progress.databasesAt !== loaded.operation.releaseId) {
    progress.databasesAt = loaded.operation.releaseId;
    await recordProgress(context.db, loaded, progress);
  }
  // Checked before each migration too: an attempt that timed out, and goes
  // on beside its retry (src/runners.ts, `takeAttempt`), applies nothing.
  const applied = await migrateDatabases(
    context.api,
    loaded.accountId,
    databases,
    loaded.manifest,
    context.store,
    async () => {
      await assertHolds(context.db, loaded.held);
    }
  );
  const models = await syncClientModelFiles(context, loaded, inventory);
  await recordStep(context.db, loaded, "migrations", {
    applied: [...applied.values()].reduce((sum, count) => sum + count, 0),
    modelFilesCopied: models.copied,
    modelFilesRemoved: models.removed,
  });
};
