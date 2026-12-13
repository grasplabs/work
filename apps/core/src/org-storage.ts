import { isSourceObject } from "@grasp-os/brain-next/objects";
import { actorOf } from "@grasp-os/shared/audit";
import { storageCategoryIds } from "@grasp-os/shared/org-storage";
import type {
  ClearCachesResult,
  OrgStorageSummary,
  StorageCategory,
  StorageCategoryId,
} from "@grasp-os/shared/org-storage";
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
// org-storage), counted for its admins in Settings → Storage: stored
// objects across its own three buckets, each in the part its key says it
// is, and its main database's size as D1 tells it after a query
// (`size_after`, SQLite's pages times their size, on Cloudflare, Miniflare
// and on-prem alike). Durable Object SQLite (chat conversations, the
// Brain's own database, workflow runs and drafts) and the shared embedding
// model's weights (`MODEL_FILES`) are not counted. Every profile binds all
// three buckets (on-prem binds each of wrangler.jsonc's,
// scripts/workerd-r2.ts).
//
// Clearing caches deletes what Apps and voice make again when they need
// it: the build cache's entries (build-cache.ts) but those a build of an
// App's preview holds (`isHeld`), and the lines said before
// (speech-cache.ts). The same as the clock's sweeps do once entries are a
// month old (builds.ts `sweepBuilds`, `sweepSpokenLines`), now: clearable
// keys are batched up to `pageSize` (R2's single-delete limit) across both
// prefixes, deleted in R2, and immediately recorded to the D1 audit outbox
// (`keepAuditEvent`, which never throws). Because R2 deletes cannot share
// a D1 transaction, auditing right after each delete batch keeps the
// unrecorded window to at most one batch and preserves the audit trail if
// a later page fails or the isolate is cut off; a clear of up to 1,000
// objects records a single event. The sweeps' own bookmarks stay: they are
// where each sweep resumes.

/** Most objects one page of a listing or one batch delete holds: R2's most. */
export const storagePageSize = 1000;

/**
 * Most pages read of one bucket (or prefix) at a time: 50,000 objects, a
 * few hundred milliseconds of R2 and well within a request's limits. A
 * scan past it says so (`truncated`), each number then at least what it
 * says; a clear past it clears the rest at the next.
 */
export const storagePageBudget = 50;

/** What the storage scan reads. */
type StorageEnv = Pick<Env, "FILES" | "BRAIN_OBJECTS" | "AUDIT_ARCHIVE" | "DB">;

/** Bounds for scanning or clearing, overridable in tests. */
export interface StorageLimits {
  pageSize?: number;
  pageBudget?: number;
}

/**
 * Hands each page of `bucket`'s objects (under `prefix`, and with their
 * custom metadata where `withMetadata`) to `take`, in key order, until
 * the last or `pageBudget` pages; whether there were more.
 */
const eachPage = async (
  bucket: R2Bucket,
  {
    prefix,
    withMetadata = false,
    pageSize = storagePageSize,
    pageBudget = storagePageBudget,
  }: {
    prefix?: string;
    withMetadata?: boolean;
    pageSize?: number;
    pageBudget?: number;
  },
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
  now: Date = new Date(),
  limits: StorageLimits = {}
): Promise<OrgStorageSummary> => {
  const categories: StorageCategory[] = storageCategoryIds.map((id) => ({
    id,
    bytes: 0,
    count: 0,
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
    if (clearable) {
      category.reclaimableBytes += size;
    }
  };
  const [files, brain, audit, database] = await Promise.all([
    eachPage(env.FILES, { ...limits, withMetadata: true }, (objects) => {
      for (const object of objects) {
        count(filePartOf(object.key), object.size, isClearable(object));
      }
    }),
    eachPage(env.BRAIN_OBJECTS, limits, (objects) => {
      for (const { key, size } of objects) {
        count(isSourceObject(key) ? "brain_sources" : "brain_index", size);
      }
    }),
    eachPage(env.AUDIT_ARCHIVE, limits, (objects) => {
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

/**
 * Deletes every clearable cache entry (`isClearable`) in batches of up to
 * `pageSize` across both cache prefixes, recording each deleted batch in
 * core's audit outbox right after its R2 delete so a partial failure or
 * isolate cutoff still leaves completed deletes audited. Then counts the
 * storage again.
 */
export const clearCaches = async (
  env: Env,
  by: Identity,
  limits: StorageLimits = {}
): Promise<ClearCachesResult> => {
  const batchSize = limits.pageSize ?? storagePageSize;
  const db = drizzle(env.DB);
  const actor = actorOf(by);
  let freedBytes = 0;
  let deletedCount = 0;
  let pendingKeys: string[] = [];
  let pendingBytes = 0;

  const flushBatch = async (): Promise<void> => {
    if (pendingKeys.length === 0) {
      return;
    }
    const keys = pendingKeys;
    const bytes = pendingBytes;
    pendingKeys = [];
    pendingBytes = 0;
    await env.FILES.delete(keys);
    deletedCount += keys.length;
    freedBytes += bytes;
    await keepAuditEvent(env, db, {
      actor,
      action: "org_settings.storage_caches.cleared",
      target: { type: "organization", id: organizationId },
      detail: { freedBytes: bytes, deletedCount: keys.length },
    });
  };

  const queuePage = async (objects: readonly R2Object[]): Promise<void> => {
    for (const object of objects) {
      if (!isClearable(object)) {
        continue;
      }
      pendingKeys.push(object.key);
      pendingBytes += object.size;
      if (pendingKeys.length >= batchSize) {
        // oxlint-disable-next-line no-await-in-loop -- flush full R2 batch before continuing
        await flushBatch();
      }
    }
  };

  for (const prefix of [buildCachePrefix, spokenLinesPrefix]) {
    // oxlint-disable-next-line no-await-in-loop -- one prefix after the other
    await eachPage(
      env.FILES,
      { ...limits, prefix, withMetadata: true },
      queuePage
    );
  }
  await flushBatch();

  return {
    freedBytes,
    deletedCount,
    storage: await storageOf(env, new Date(), limits),
  };
};
