import { chatRefSchema } from "@grasp-os/shared/ids";
import { storageCategoryIds } from "@grasp-os/shared/org-storage";
import type {
  ClearCachesResult,
  StorageCategory,
} from "@grasp-os/shared/org-storage";
import type { Identity } from "@grasp-os/shared/rpc";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { buildSweepKey, cacheKeyOf, writeCache } from "../src/build-cache.ts";
import { chatFileKey } from "../src/chat-file-store.ts";
import { appFilesPrefix } from "../src/file-host.ts";
import { clearCaches, storageOf } from "../src/org-storage.ts";
import { packageFileKey } from "../src/packages/files.ts";
import { artifactKey } from "../src/sealed-artifacts.ts";
import { spokenLinesSweepKey, storedKeyOf } from "../src/speech-cache.ts";
import { stagedAttachmentKey } from "../src/workflows/kept-email.ts";
import { runFilesPrefix } from "../src/workflows/run-files.ts";
import { mockIdp } from "./idp.ts";
import {
  auditedDuring,
  openRpc,
  outcome,
  signedIn,
  signedInApi,
  staffPerson,
} from "./sign-in.ts";

// What the organization stores, and clearing its caches (src/org-storage.ts).
// These tests start from the ways they can fail: someone but an admin
// reading how much the organization keeps, or clearing it; a clear that
// deletes what an App's preview runs on, a file that isn't a cache, or a
// sweep's bookmark; an object counted in the wrong part, or Grasp's model
// weights counted as the client's; a scan that hits its page budget
// without saying so; and a clear left out of the audit log, recorded once
// per object, or losing its audit event when a later batch fails.

const idp = mockIdp();

/** The client's own buckets, and Grasp's model weights beside them. */
const buckets = [
  env.FILES,
  env.BRAIN_OBJECTS,
  env.AUDIT_ARCHIVE,
  env.MODEL_FILES,
] as const;

/** Every key in `bucket`, in order. */
const keysOf = async (bucket: R2Bucket): Promise<string[]> => {
  const { objects } = await bucket.list({ limit: 1000 });
  return objects.map(({ key }) => key);
};

/** An object of `bytes` bytes under `key`. */
const put = async (bucket: R2Bucket, key: string, bytes: number) => {
  await bucket.put(key, "x".repeat(bytes));
};

/** The keys of the cache entries, the one a preview holds among them. */
interface Kept {
  entry: string;
  held: string;
  spoken: string;
}

/** One object of every kind core keeps, each of its own size. */
const keepOneOfEach = async (): Promise<Kept> => {
  const entry = await cacheKeyOf("page-build", ["storage", "loose"]);
  const held = await cacheKeyOf("page-build", ["storage", "held"]);
  const spoken = `${await storedKeyOf("Welcome to Grasp")}line.json`;
  await Promise.all([
    put(env.FILES, `${appFilesPrefix}store-1/file-1/0.a`, 300),
    put(env.FILES, `${appFilesPrefix}store-1/file-2/0.b`, 700),
    put(env.FILES, `${runFilesPrefix}run-1/file-1/c`, 120),
    put(env.FILES, stagedAttachmentKey("trigger-1", "message-1", 0), 80),
    put(
      env.FILES,
      chatFileKey(
        chatRefSchema.parse({ workspaceId: "workspace-1", chatId: "chat-1" }),
        "file-1"
      ),
      50
    ),
    writeCache(env, entry, "e".repeat(400)),
    writeCache(env, held, "h".repeat(600), { held: true }),
    put(env.FILES, spoken, 90),
    put(env.FILES, buildSweepKey, 10),
    put(env.FILES, spokenLinesSweepKey, 5),
    put(env.FILES, "apps/app-1/trees/tree-1.json", 30),
    put(env.FILES, artifactKey("ab".repeat(32), "1"), 20),
    put(env.FILES, packageFileKey("cd".repeat(32)), 15),
    put(env.FILES, "organization/logo/logo-1", 25),
    put(env.BRAIN_OBJECTS, "sources/source-1", 11),
    put(env.BRAIN_OBJECTS, "people/person-1/sources/source-2", 22),
    put(env.BRAIN_OBJECTS, "vectors/model-1/vector-1", 44),
    put(env.BRAIN_OBJECTS, "people/person-1/vectors/model-1/vector-2", 55),
    put(env.BRAIN_OBJECTS, "exports/export-1", 6),
    put(env.AUDIT_ARCHIVE, "stretch-1", 77),
    put(env.AUDIT_ARCHIVE, "stretch-2", 23),
    put(env.MODEL_FILES, "storage-test/weights.bin", 5000),
  ]);
  return { entry, held, spoken };
};

/** A part as counted, with nothing reclaimable unless said. */
const part = (
  id: StorageCategory["id"],
  bytes: number,
  count: number,
  reclaimableBytes = 0
): StorageCategory => ({ id, bytes, count, reclaimableBytes });

describe("the organization's storage", () => {
  beforeEach(async () => {
    for (const bucket of buckets) {
      // oxlint-disable-next-line no-await-in-loop -- one bucket after the other
      const keys = await keysOf(bucket);
      if (keys.length > 0) {
        // oxlint-disable-next-line no-await-in-loop -- as above
        await bucket.delete(keys);
      }
    }
  });

  it("counts every object in the part its key says, with the database, and never Grasp's model weights", async () => {
    await keepOneOfEach();
    const admin = await signedInApi(idp, "admin");

    const storage = await admin.api.orgSettings.storage();
    const database = storage.categories.find(({ id }) => id === "workspace_db");

    expect({
      ids: storage.categories.map(({ id }) => id),
      parts: storage.categories.filter(({ id }) => id !== "workspace_db"),
      database: {
        count: database?.count,
        kept: (database?.bytes ?? 0) > 0,
        reclaimable: database?.reclaimableBytes,
      },
      total: storage.totalBytes - (database?.bytes ?? 0),
      reclaimable: storage.reclaimableCacheBytes,
      truncated: storage.truncated,
    }).toStrictEqual({
      ids: [...storageCategoryIds],
      parts: [
        part("brain_sources", 33, 2),
        part("brain_index", 105, 3),
        part("app_files", 1000, 2),
        part("workflow_files", 200, 2),
        part("chat_files", 50, 1),
        // The loose entry and the spoken line, never what a preview holds
        // or a sweep's bookmark.
        part("caches", 1105, 5, 490),
        part("apps_releases", 90, 4),
        part("audit_archive", 100, 2),
      ],
      database: { count: 1, kept: true, reclaimable: 0 },
      total: 33 + 105 + 1000 + 200 + 50 + 1105 + 90 + 100,
      reclaimable: 490,
      truncated: false,
    });
  });

  it("marks the summary truncated when a bucket exceeds the scan budget", async () => {
    await Promise.all([
      put(env.BRAIN_OBJECTS, "sources/a", 10),
      put(env.BRAIN_OBJECTS, "sources/b", 20),
      put(env.BRAIN_OBJECTS, "sources/c", 30),
    ]);

    const summary = await storageOf(env, new Date("2026-12-13T12:00:00.000Z"), {
      pageSize: 2,
      pageBudget: 1,
    });
    const sources = summary.categories.find(({ id }) => id === "brain_sources");

    expect({
      truncated: summary.truncated,
      sources,
    }).toStrictEqual({
      truncated: true,
      sources: part("brain_sources", 30, 2),
    });
  });

  it("clears the caches but what a preview holds, and records it once with what it freed", async () => {
    const kept = await keepOneOfEach();
    const admin = await signedInApi(idp, "admin");
    const before = await keysOf(env.FILES);

    const results: ClearCachesResult[] = [];
    const events = await auditedDuring(async () => {
      const first = await admin.api.orgSettings.clearCaches();
      // Nothing left to clear: nothing is recorded.
      results.push(first, await admin.api.orgSettings.clearCaches());
    });
    const [cleared, again] = results;
    const after = await keysOf(env.FILES);

    expect({
      freed: cleared?.freedBytes,
      deleted: cleared?.deletedCount,
      gone: before.filter((key) => !after.includes(key)),
      heldKept: after.includes(kept.held),
      caches: cleared?.storage.categories.find(({ id }) => id === "caches"),
      reclaimable: cleared?.storage.reclaimableCacheBytes,
      again: [again?.freedBytes, again?.deletedCount],
      events: events.map(({ action, actor, target, detail }) => ({
        action,
        actor,
        target,
        detail,
      })),
    }).toStrictEqual({
      freed: 490,
      deleted: 2,
      gone: [kept.entry, kept.spoken].toSorted(),
      heldKept: true,
      caches: part("caches", 615, 3),
      reclaimable: 0,
      again: [0, 0],
      events: [
        {
          action: "org_settings.storage_caches.cleared",
          actor: { type: "person", userId: admin.userId },
          target: { type: "organization", id: "organization" },
          detail: { freedBytes: 490, deletedCount: 2 },
        },
      ],
    });
  });

  it("records completed delete batches even when a later batch fails", async () => {
    const [first, second, third] = await Promise.all([
      cacheKeyOf("page-build", ["storage", "batch-1"]),
      cacheKeyOf("page-build", ["storage", "batch-2"]),
      cacheKeyOf("page-build", ["storage", "batch-3"]),
    ]);
    await Promise.all([
      writeCache(env, first, "a".repeat(100)),
      writeCache(env, second, "b".repeat(200)),
      writeCache(env, third, "c".repeat(300)),
    ]);

    let deleteCalls = 0;
    const failingFiles = new Proxy(env.FILES, {
      get(target, prop, receiver) {
        if (prop === "list") {
          return async (options?: R2ListOptions) => await target.list(options);
        }
        if (prop === "delete") {
          return async (keys: string | string[]) => {
            deleteCalls += 1;
            if (deleteCalls === 2) {
              throw new Error("r2-batch-failed");
            }
            await target.delete(keys);
          };
        }
        // SAFETY: Proxy get trap delegates untouched R2Bucket properties to the underlying binding.
        return Reflect.get(target, prop, receiver) as unknown;
      },
    });
    const partialEnv: Env = { ...env, FILES: failingFiles };
    const admin: Identity = {
      userId: "admin-partial-test",
      email: "admin@acme.test",
      name: "Admin",
      role: "admin",
      staff: false,
      teams: [],
      expiresAt: "2026-12-13T15:00:00.000Z",
    };

    let caught: unknown;
    const events = await auditedDuring(async () => {
      try {
        await clearCaches(partialEnv, admin, { pageSize: 2 });
      } catch (error) {
        caught = error;
      }
    });
    const remaining = await keysOf(env.FILES);
    const leftover = await env.FILES.head(remaining[0] ?? "");

    expect({
      error: caught instanceof Error ? caught.message : undefined,
      remainingCount: remaining.length,
      events: events.map(({ action, actor, target, detail }) => ({
        action,
        actor,
        target,
        detail,
      })),
    }).toStrictEqual({
      error: "r2-batch-failed",
      remainingCount: 1,
      events: [
        {
          action: "org_settings.storage_caches.cleared",
          actor: { type: "person", userId: admin.userId },
          target: { type: "organization", id: "organization" },
          detail: {
            freedBytes: 600 - (leftover?.size ?? 0),
            deletedCount: 2,
          },
        },
      ],
    });
  });

  it("is counted and cleared by admins alone, Grasp's staff among them", async () => {
    const kept = await keepOneOfEach();
    const builder = await signedInApi(idp, "builder");
    const member = await signedInApi(idp, "user");
    const staff = await signedIn(idp, "grasp-staff", staffPerson());
    const { core } = await openRpc(staff);
    using staffApi = core.authenticate();

    const refused = {
      builderReads: await outcome(builder.api.orgSettings.storage()),
      memberReads: await outcome(member.api.orgSettings.storage()),
      builderClears: await outcome(builder.api.orgSettings.clearCaches()),
      memberClears: await outcome(member.api.orgSettings.clearCaches()),
    };
    const refusedLeft = await keysOf(env.FILES);
    const staffReads = await outcome(staffApi.orgSettings.storage());
    const staffClears = await outcome(staffApi.orgSettings.clearCaches());
    const staffLeft = await keysOf(env.FILES);

    expect({
      refused,
      stillThere: refusedLeft.includes(kept.entry),
      staffReads,
      staffClears,
      clearedByStaff: !staffLeft.includes(kept.entry),
    }).toStrictEqual({
      refused: {
        builderReads: "role.forbidden",
        memberReads: "role.forbidden",
        builderClears: "role.forbidden",
        memberClears: "role.forbidden",
      },
      stillThere: true,
      staffReads: "ok",
      staffClears: "ok",
      clearedByStaff: true,
    });
  });
});
