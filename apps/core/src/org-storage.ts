import { isSourceObject } from "@grasp-os/brain-next/objects";
import { actorOf } from "@grasp-os/shared/audit";
import { log } from "@grasp-os/shared/log";
import {
  storageCategoryIds,
  storageIncludedBytes,
  storageOverageStepBytes,
  storageOverageStepEur,
} from "@grasp-os/shared/org-storage";
import type {
  ClearCachesResult,
  OrgStorageSummary,
  StorageCategory,
  StorageCategoryId,
} from "@grasp-os/shared/org-storage";
import { isAdmin, roleErrors } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import { drizzle } from "drizzle-orm/d1";

import { keepAuditEvent } from "./audit-outbox.ts";
import { organizationId } from "./auth/auth.ts";
import { buildCachePrefix, buildSweepKey, isHeld } from "./build-cache.ts";
import { chatFilesPrefix } from "./chat-file-store.ts";
import { appFilesPrefix } from "./file-host.ts";
import { spokenLinesPrefix, spokenLinesSweepKey } from "./speech-cache.ts";
import { stagedEmailPrefix } from "./workflows/kept-email.ts";
import { runFilesPrefix } from "./workflows/run-files.ts";

// What the organization keeps in its deployment (@grasp-os/shared/
// org-storage), counted for its admins in Settings → Storage: every object
// of its own three buckets, each in the part its key says it is, and its
// database's size as D1 tells it after a query (`size_after`, SQLite's
// pages times their size, on Cloudflare, Miniflare and on-prem alike).
// Never the embedding model's weights (`MODEL_FILES`): Grasp's, the same
// for every client. Every profile binds all three buckets (on-prem binds
// each of wrangler.jsonc's, scripts/workerd-r2.ts).
//
// Clearing caches deletes what Apps and voice make again when they need
// it: the build cache's entries (build-cache.ts) but those a build of an
// App's preview holds (`isHeld`), and the lines said before
// (speech-cache.ts). The same as the clock's sweeps do once entries are a
// month old (builds.ts `sweepBuilds`, `sweepSpokenLines`), now: each page
// listed is deleted at once, as the sweep does, so an entry a preview
// comes to hold in between is the one that can go, and that preview builds
// again at its next open, as when the sweep took its seal
// (app-preview.ts). The sweeps' own bookmarks stay: they are where each
// sweep resumes. One audit event per clear, with what it freed.

/** Most objects one page of a listing holds: R2's most. */
const pageSize = 1000;

/**
 * Most pages read of one bucket (or prefix) at a time: 50,000 objects, a
 * few hundred milliseconds of R2 and well within a request's limits. A
 * scan past it says so (`truncated`), each number then at least what it
 * says; a clear past it clears the rest at the next.
 */
const pageBudget = 50;

/** What the storage scan reads. */
type StorageEnv = Pick<Env, "FILES" | "BRAIN_OBJECTS" | "AUDIT_ARCHIVE" | "DB">;

/**
 * Hands each page of `bucket`'s objects (under `prefix`, and with their
 * custom metadata where `withMetadata`) to `take`, in key order, until
 * the last or `pageBudget` pages; whether there were more.
 */
const eachPage = async (
  bucket: R2Bucket,
  { prefix, withMetadata = false }: { prefix?: string; withMetadata?: boolean },
  take: (objects: readonly R2Object[]) => void | Promise<void>
): Promise<boolean> => {
  let cursor: string | undefined;
  for (let page = 0; page < pageBudget; page += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one page after the other, by R2's cursor
    const listed = await bucket.list({
      limit: pageSize,
      ...(prefix === undefined ? {} : { prefix }),
      ...(withMetadata ? { include: ["customMetadata"] } : {}),
      ...(cursor === undefined ? {} : { cursor }),
    });
    // oxlint-disable-next-line no-await-in-loop -- a page taken before the next is listed
    await take(listed.objects);
    if (!listed.truncated) {
      return false;
    }
    ({ cursor } = listed);
  }
  return true;
};

/**
 * The part an object of the file bucket is in, by its key: each prefix as
 * the module that writes under it names it, and whatever else core keeps
 * there (Apps' trees, pictures and releases, blueprints, page frames,
 * package builds, the logo) with the Apps and their releases.
 */
const filePartOf = (key: string): StorageCategoryId => {
  if (key.startsWith(appFilesPrefix)) {
    return "app_files";
  }
  if (key.startsWith(runFilesPrefix) || key.startsWith(stagedEmailPrefix)) {
    return "workflow_files";
  }
  if (key.startsWith(chatFilesPrefix)) {
    return "chat_files";
  }
  if (
    key.startsWith(buildCachePrefix) ||
    key.startsWith(spokenLinesPrefix) ||
    key === buildSweepKey ||
    key === spokenLinesSweepKey
  ) {
    return "caches";
  }
  return "apps_releases";
};

/** Whether clearing caches deletes `object`: a build cache entry no preview holds, or a line said before. */
const isClearable = (object: R2Object): boolean =>
  (object.key.startsWith(buildCachePrefix) && !isHeld(object)) ||
  object.key.startsWith(spokenLinesPrefix);

/** The database's size in bytes, as D1 reports it after a query. */
const databaseBytes = async (db: D1Database): Promise<number> => {
  const { meta } = await db.prepare("SELECT 1").run();
  return meta.size_after;
};

/** The organization's storage, counted now. */
export const storageOf = async (
  env: StorageEnv,
  now: Date = new Date()
): Promise<OrgStorageSummary> => {
  const categories: StorageCategory[] = storageCategoryIds.map((id) => ({
    id,
    bytes: 0,
    count: 0,
    largestBytes: 0,
    reclaimableBytes: 0,
  }));
  const byId = new Map(categories.map((category) => [category.id, category]));
  const count = (id: StorageCategoryId, size: number, clearable = false) => {
    const category = byId.get(id);
    if (category === undefined) {
      return;
    }
    category.bytes += size;
    category.count += 1;
    category.largestBytes = Math.max(category.largestBytes, size);
    if (clearable) {
      category.reclaimableBytes += size;
    }
  };
  const [files, brain, audit, database] = await Promise.all([
    eachPage(env.FILES, { withMetadata: true }, (objects) => {
      for (const object of objects) {
        count(filePartOf(object.key), object.size, isClearable(object));
      }
    }),
    eachPage(env.BRAIN_OBJECTS, {}, (objects) => {
      for (const { key, size } of objects) {
        count(isSourceObject(key) ? "brain_sources" : "brain_index", size);
      }
    }),
    eachPage(env.AUDIT_ARCHIVE, {}, (objects) => {
      for (const { size } of objects) {
        count("audit_archive", size);
      }
    }),
    databaseBytes(env.DB),
  ]);
  if (database > 0) {
    count("workspace_db", database);
  }
  return {
    includedBytes: storageIncludedBytes,
    overageStepBytes: storageOverageStepBytes,
    overageStepEur: storageOverageStepEur,
    totalBytes: categories.reduce((sum, { bytes }) => sum + bytes, 0),
    reclaimableCacheBytes: categories.reduce(
      (sum, { reclaimableBytes }) => sum + reclaimableBytes,
      0
    ),
    scannedAt: now.toISOString(),
    truncated: files || brain || audit,
    categories,
  };
};

/** Admins only, Grasp staff among them: whoever else asks is refused, and logged. */
export const requireStorageAdmin = (by: Identity): void => {
  if (!isAdmin(by.role)) {
    log.warn("org_settings.refused", { actor: by.userId, kind: "storage" });
    throw roleErrors.create("role.forbidden");
  }
};

/**
 * Deletes every clearable cache entry (`isClearable`), a page at a time
 * as it is listed, for `by`, then counts the storage again. Audited once
 * when it deleted anything, even when a later page failed.
 */
export const clearCaches = async (
  env: Env,
  by: Identity
): Promise<ClearCachesResult> => {
  let freedBytes = 0;
  let deletedCount = 0;
  const clearPage = async (objects: readonly R2Object[]): Promise<void> => {
    const clearable = objects.filter(isClearable);
    if (clearable.length === 0) {
      return;
    }
    await env.FILES.delete(clearable.map(({ key }) => key));
    deletedCount += clearable.length;
    freedBytes += clearable.reduce((sum, { size }) => sum + size, 0);
  };
  try {
    for (const prefix of [buildCachePrefix, spokenLinesPrefix]) {
      // oxlint-disable-next-line no-await-in-loop -- one prefix after the other
      await eachPage(env.FILES, { prefix, withMetadata: true }, clearPage);
    }
  } finally {
    if (deletedCount > 0) {
      await keepAuditEvent(env, drizzle(env.DB), {
        actor: actorOf(by),
        action: "org_settings.storage_caches.cleared",
        target: { type: "organization", id: organizationId },
        detail: { freedBytes, deletedCount },
      });
    }
  }
  return { freedBytes, deletedCount, storage: await storageOf(env) };
};
