import { chatRefSchema } from "@grasp-os/shared/ids";
import { storageCategoryIds } from "@grasp-os/shared/org-storage";
import type { StorageCategory } from "@grasp-os/shared/org-storage";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { buildSweepKey, cacheKeyOf, writeCache } from "../src/build-cache.ts";
import { chatFileKey } from "../src/chat-file-store.ts";
import { appFilesPrefix } from "../src/file-host.ts";
import { storageOf } from "../src/org-storage.ts";
import { packageFileKey } from "../src/packages/files.ts";
import { artifactKey } from "../src/sealed-artifacts.ts";
import { spokenLinesSweepKey, storedKeyOf } from "../src/speech-cache.ts";
import { stagedAttachmentKey } from "../src/workflows/kept-email.ts";
import { runFilesPrefix } from "../src/workflows/run-files.ts";
import { mockIdp } from "./idp.ts";
import {
  letSessionRecheckPass,
  openRpc,
  outcome,
  signedIn,
  signedInApi,
  signedInWithRole,
  staffPerson,
} from "./sign-in.ts";

// What the organization stores (src/org-storage.ts), read-only for admins.
// These tests start from the ways it can fail: someone other than an admin
// reading how much the organization keeps; an object counted in the wrong
// part, a multi-chunk App file miscounted, or Grasp's model weights
// counted as the client's; or a scan that hits its page budget (including
// on short R2 pages) without saying so.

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

/** One object of every kind core keeps, including a multi-chunk App upload, each of its own size. */
const keepOneOfEach = async (): Promise<void> => {
  const entry = await cacheKeyOf("page-build", ["storage", "loose"]);
  const held = await cacheKeyOf("page-build", ["storage", "held"]);
  const spoken = `${await storedKeyOf("Welcome to Grasp")}line.json`;
  await Promise.all([
    // One multi-chunk App upload (3 separately keyed chunks) + a single-chunk upload.
    put(env.FILES, `${appFilesPrefix}store-1/file-chunked/0.a`, 250),
    put(env.FILES, `${appFilesPrefix}store-1/file-chunked/1.b`, 250),
    put(env.FILES, `${appFilesPrefix}store-1/file-chunked/2.c`, 200),
    put(env.FILES, `${appFilesPrefix}store-1/file-single/0.d`, 300),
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
};

/** A part as counted. */
const part = (
  id: StorageCategory["id"],
  bytes: number,
  count: number
): StorageCategory => ({ id, bytes, count });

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

  it("counts stored items in each part (including multi-chunk uploads) and never Grasp's model weights", async () => {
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
      },
      total: storage.totalBytes - (database?.bytes ?? 0),
      truncated: storage.truncated,
    }).toStrictEqual({
      ids: [...storageCategoryIds],
      parts: [
        part("brain_sources", 33, 2),
        part("brain_index", 105, 3),
        part("app_files", 1000, 4),
        part("workflow_files", 200, 2),
        part("chat_files", 50, 1),
        part("caches", 1105, 5),
        part("apps_releases", 90, 4),
        part("audit_archive", 100, 2),
      ],
      database: { count: 1, kept: true },
      total: 33 + 105 + 1000 + 200 + 50 + 1105 + 90 + 100,
      truncated: false,
    });
  });

  it("marks the summary truncated when a bucket exceeds the scan budget, including on short pages", async () => {
    await Promise.all([
      put(env.BRAIN_OBJECTS, "sources/a", 10),
      put(env.BRAIN_OBJECTS, "sources/b", 20),
      put(env.BRAIN_OBJECTS, "sources/c", 30),
    ]);

    // Simulate an R2/on-prem listing returning short pages (1 object per page even though limit is 1000).
    const shortPageBrain = new Proxy(env.BRAIN_OBJECTS, {
      get(target, prop, receiver) {
        if (prop === "list") {
          return async (options?: R2ListOptions) =>
            await target.list({ ...options, limit: 1 });
        }
        // SAFETY: Proxy delegates untouched R2Bucket properties to the underlying binding.
        return Reflect.get(target, prop, receiver) as unknown;
      },
    });
    const summary = await storageOf(
      { ...env, BRAIN_OBJECTS: shortPageBrain },
      new Date("2026-12-13T12:00:00.000Z"),
      { pageSize: 1000, pageBudget: 2 }
    );
    const sources = summary.categories.find(({ id }) => id === "brain_sources");

    expect({
      truncated: summary.truncated,
      sources,
    }).toStrictEqual({
      truncated: true,
      sources: part("brain_sources", 30, 2),
    });
  });

  it("is counted by admins alone, Grasp's staff among them", async () => {
    await keepOneOfEach();
    const builder = await signedInApi(idp, "builder");
    const member = await signedInApi(idp, "user");
    const staff = await signedIn(idp, "grasp-staff", staffPerson());
    const { core } = await openRpc(staff);
    using staffApi = core.authenticate();

    expect({
      builderReads: await outcome(builder.api.orgSettings.storage()),
      memberReads: await outcome(member.api.orgSettings.storage()),
      staffReads: await outcome(staffApi.orgSettings.storage()),
    }).toStrictEqual({
      builderReads: "role.forbidden",
      memberReads: "role.forbidden",
      staffReads: "ok",
    });
  });

  it("refuses the totals when an admin is demoted while the scan is under way", async () => {
    const other = await signedInApi(idp, "admin");
    const demoted = await signedInWithRole(idp, "admin");
    const inScan = Promise.withResolvers<boolean>();
    const resume = Promise.withResolvers<boolean>();
    let paused = false;
    const pausedBrain = new Proxy(env.BRAIN_OBJECTS, {
      get(target, prop, receiver) {
        if (prop === "list") {
          return async (options?: R2ListOptions) => {
            if (!paused) {
              paused = true;
              inScan.resolve(true);
              await resume.promise;
            }
            return await target.list(options);
          };
        }
        // SAFETY: Proxy delegates untouched R2Bucket properties to the underlying binding.
        return Reflect.get(target, prop, receiver) as unknown;
      },
    });
    const { core } = await openRpc(demoted.session, {
      coreEnv: { ...env, BRAIN_OBJECTS: pausedBrain },
    });
    using api = core.authenticate();

    const scan = api.orgSettings.storage();
    await inScan.promise;
    await other.api.members.setRole(demoted.userId, "user");
    using _clock = letSessionRecheckPass();
    resume.resolve(true);

    await expect(outcome(scan)).resolves.toBe("role.forbidden");
  });
});
