import { isSourceObject } from "@grasp-os/brain-next/objects";
import { storageCategoryIds } from "@grasp-os/shared/org-storage";
import type {
  OrgStorageSummary,
  StorageCategory,
  StorageCategoryId,
} from "@grasp-os/shared/org-storage";

import { buildCachePrefix, buildSweepKey } from "./build-cache.ts";
import { chatFilesPrefix } from "./chat-file-store.ts";
import { appFilesPrefix } from "./file-host.ts";
import { spokenLinesPrefix, spokenLinesSweepKey } from "./speech-cache.ts";
import { stagedEmailPrefix } from "./workflows/kept-email.ts";
import { runFilesPrefix } from "./workflows/run-files.ts";

// What the organization keeps in its deployment (@grasp-os/shared/
// org-storage), counted read-only for its admins in Settings → Storage:
// stored objects across its own three buckets, each in the part its key
// says it is, and its main database's size as D1 tells it after a query
// (`size_after`, SQLite's pages times their size, on Cloudflare, Miniflare
// and on-prem alike). Durable Object SQLite (chat conversations, the
// Brain's own database, workflow runs and drafts) and the shared embedding
// model's weights (`MODEL_FILES`) are not counted. Every profile binds all
// three buckets (on-prem binds each of wrangler.jsonc's,
// scripts/workerd-r2.ts).

/** Most objects one page of a listing asks for: R2's most. */
export const storagePageSize = 1000;

/**
 * Most pages read of one bucket at a time: bounded to stay well within a
 * request's subrequest and time limits. A scan past it says so
 * (`truncated`), each number then a minimum.
 */
export const storagePageBudget = 50;

/** What the storage scan reads. */
type StorageEnv = Pick<Env, "FILES" | "BRAIN_OBJECTS" | "AUDIT_ARCHIVE" | "DB">;

/** Bounds for scanning, overridable in tests. */
export interface StorageLimits {
  pageSize?: number;
  pageBudget?: number;
}

/**
 * Hands each page of `bucket`'s objects to `take`, in key order, until
 * the last or `pageBudget` pages; whether there were more.
 */
const eachPage = async (
  bucket: R2Bucket,
  { pageSize = storagePageSize, pageBudget = storagePageBudget }: StorageLimits,
  take: (objects: readonly R2Object[]) => void
): Promise<boolean> => {
  let cursor: string | undefined;
  for (let page = 0; page < pageBudget; page += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one page after the other, by R2's cursor
    const listed = await bucket.list({
      limit: pageSize,
      ...(cursor === undefined ? {} : { cursor }),
    });
    take(listed.objects);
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
  }));
  const byId = new Map(categories.map((category) => [category.id, category]));
  const count = (id: StorageCategoryId, size: number) => {
    const category = byId.get(id);
    if (category === undefined) {
      return;
    }
    category.bytes += size;
    category.count += 1;
  };
  const [files, brain, audit, database] = await Promise.all([
    eachPage(env.FILES, limits, (objects) => {
      for (const { key, size } of objects) {
        count(filePartOf(key), size);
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
    scannedAt: now.toISOString(),
    truncated: files || brain || audit,
    categories,
  };
};
