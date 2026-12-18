import {
  MAX_BLOBS_PER_RELEASE,
  MAX_MANIFEST_BYTES,
  assetKey,
  blobsOf,
  manifestKey,
  moduleKey,
  proofKey,
  sha256OfBytes,
} from "@grasp-os/shared/release";
import { nextReleaseId as nextPublishedId } from "@grasp-os/shared/release-id";
import { createScheduledController } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vite-plus/test";

import { alertEventSchema } from "../src/alerts/alert.ts";
import { adminDatabase } from "../src/db/act.ts";
import {
  alertChannels,
  alerts,
  auditEvents,
  channels,
  releaseImportFailures,
  releaseImportProgress,
  releases,
} from "../src/db/schema.ts";
import worker from "../src/index.ts";
import {
  importReleases,
  MAX_RELEASES_PER_RUN,
  MAX_REQUESTS_PER_RUN,
} from "../src/releases/import.ts";
import type { ImportStore } from "../src/releases/import.ts";
import { channelReleases } from "../src/rollout/targets.ts";
import { mockGitHub } from "./github.ts";
import {
  buildRelease,
  manifestSha256Of,
  nextReleaseId,
  publishRelease,
  putBlobs,
  putManifest,
} from "./releases.ts";
import type { TestRelease } from "./releases.ts";

mockGitHub();

const db = adminDatabase(env.DB);

const releaseRow = async (id: string) => {
  const [row] = await db.select().from(releases).where(eq(releases.id, id));
  return row;
};

const eventsFor = async (action: string, id: string) =>
  await db
    .select()
    .from(auditEvents)
    .where(and(eq(auditEvents.action, action), eq(auditEvents.target, id)));

const importEvents = async (id: string) =>
  await eventsFor("release.import", id);

const failureRow = async (id: string) => {
  const [row] = await db
    .select()
    .from(releaseImportFailures)
    .where(eq(releaseImportFailures.releaseId, id));
  return row;
};

const progressRow = async (id: string) => {
  const [row] = await db
    .select()
    .from(releaseImportProgress)
    .where(eq(releaseImportProgress.releaseId, id));
  return row;
};

/** Release `id`'s failure: how many attempts, and what it's refused for good for. */
const refusalOf = async (id: string) => {
  const row = await failureRow(id);
  return { attempts: row?.attempts, refused: row?.refused };
};

/** What release `id`'s alert says: its kind and code, and the channels its failure reached. */
const alertOf = async (id: string) => {
  const [row] = await db
    .select()
    .from(alerts)
    .where(eq(alerts.key, `import:${id}`));
  const event = alertEventSchema.parse(JSON.parse(row?.event ?? "null"));
  return {
    kind: event.kind,
    code: "code" in event ? event.code : undefined,
    pending: row?.pending,
    told: row?.told,
  };
};

/**
 * Publishes a release newer than every one before it, imported first: a
 * proof refusal of an older one is final.
 */
const newerPublished = async () =>
  await publishRelease({ notes: "feat(core): newer" });

const MINUTE = 60 * 1000;

/** `minutes` from now: a later run, past a failed release's wait. */
const inMinutes = (minutes: number): Date =>
  new Date(Date.now() + minutes * MINUTE);

/** Runs an import, with the failures it logs kept out of the test output. */
const runImport = async (
  store: ImportStore = env.RELEASES,
  options: { now?: Date } = {}
) => {
  const errors = vi.spyOn(console, "error").mockImplementation(() => {
    // Failed imports are logged; the tests read the result instead.
  });
  try {
    return await importReleases(store, db, "production", options);
  } finally {
    errors.mockRestore();
  }
};

const tally = (counts: Map<string, number>, key: string): void => {
  counts.set(key, (counts.get(key) ?? 0) + 1);
};

/**
 * `env.RELEASES`, counting the reads and the heads of each key, R2 failing
 * a read of `failing` as long as `failing.times` lasts (Infinity: always).
 */
const countingStore = (failing?: { key: string; times: number }) => {
  const reads = new Map<string, number>();
  const heads = new Map<string, number>();
  const store: ImportStore = {
    list: async (options) => await env.RELEASES.list(options),
    head: async (key: string) => {
      tally(heads, key);
      return await env.RELEASES.head(key);
    },
    get: async (key: string) => {
      tally(reads, key);
      if (failing !== undefined && key === failing.key && failing.times > 0) {
        failing.times -= 1;
        throw new Error("We encountered an internal error. Please try again.");
      }
      return await env.RELEASES.get(key);
    },
  };
  return { store, reads, heads };
};

/** Where a release's one static asset is stored. */
const assetOf = (release: TestRelease): string => {
  const [hash] = Object.keys(release.manifest.assets);
  if (hash === undefined) {
    throw new Error("expected an asset");
  }
  return assetKey(hash);
};

/** Replaces `text` with text of the same length but other bytes. */
const sameSizeOther = (text: string): string =>
  text.replaceAll(/[0-9a-f]/gu, (char) => (char === "0" ? "1" : "0"));

/**
 * 1,150 static assets, each of `token`'s own but those at the indexes
 * `others` names, which are `other`'s: with a release's modules and
 * migrations, about as many blobs as a release built from main today
 * (1,163).
 */
const largeAssets = (
  token: string,
  { other = token, others = 0 }: { other?: string; others?: number } = {}
): Record<string, string> =>
  Object.fromEntries(
    Array.from({ length: 1150 }, (_, index) => [
      `/asset-${index}.txt`,
      `${index < others ? other : token} ${index}`,
    ])
  );

/** A release of about as many blobs as one built from main today. */
const largeRelease = async (notes: string) =>
  await publishRelease({ notes, assets: largeAssets(crypto.randomUUID()) });

/** The admin's every-minute cron, at minute `minute` of an hour: every fifth its tick. */
const cronAt = (minute: number) =>
  createScheduledController({
    cron: "* * * * *",
    scheduledTime: Date.UTC(2026, 10, 27, 12, minute),
  });

/** Every read `reads` counted, the manifests' included. */
const allReads = (reads: ReadonlyMap<string, number>): number =>
  [...reads.values()].reduce((sum, count) => sum + count, 0);

describe("importing releases", () => {
  it("records a published release once its blobs verify, and audits it", async () => {
    const release = await publishRelease({ notes: "feat(core): one" });

    const result = await runImport();

    expect(result.imported).toContain(release.id);
    const row = await releaseRow(release.id);
    expect(row).toMatchObject({
      commitSha: release.manifest.commit,
      notes: "feat(core): one",
      manifestSha256: await sha256OfBytes(
        new TextEncoder().encode(release.manifestText)
      ),
      builtAt: new Date(release.manifest.createdAt),
    });
    const events = await importEvents(release.id);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      actor: "system",
      clientId: null,
      detail: JSON.stringify({
        commit: release.manifest.commit,
        manifestSha256: row?.manifestSha256,
      }),
    });
  });

  it("changes nothing when it runs again", async () => {
    const release = await publishRelease({ notes: "feat(core): again" });
    await runImport();
    const first = await releaseRow(release.id);
    const { store, reads, heads } = countingStore();

    const again = await runImport(store);

    expect(again.imported).not.toContain(release.id);
    expect([allReads(reads), allReads(heads)]).toStrictEqual([0, 0]);
    await expect(releaseRow(release.id)).resolves.toStrictEqual(first);
    await expect(importEvents(release.id)).resolves.toHaveLength(1);
  });

  it("rechecks proofs and each distinct model blob on retry without fetching the previous manifest", async () => {
    await publishRelease({ notes: "feat(core): before the model" });
    await runImport();
    const weights = `weights ${crypto.randomUUID()}`;
    const release = await publishRelease({
      notes: "feat(core): model retry",
      modelFiles: { tokens: "shared", vocabulary: "shared", weights },
    });
    const [tokens, , model] = release.manifest.modelFiles;
    if (tokens === undefined || model === undefined) {
      throw new Error("expected tokens and weights");
    }
    await env.RELEASES.delete(model.r2Key);
    const first = await runImport();
    expect(first.failed).toContain(release.id);
    await expect(progressRow(release.id)).resolves.toMatchObject({
      verifiedBlobs: blobsOf(release.manifest).length,
    });

    await env.RELEASES.put(model.r2Key, weights, { sha256: model.sha256 });
    const { store, reads, heads } = countingStore();
    const retry = await runImport(store, { now: inMinutes(2) });
    const digest = await manifestSha256Of(release);

    expect(retry.imported).toContain(release.id);
    expect({ reads, heads }).toStrictEqual({
      reads: new Map([
        [manifestKey(release.id), 1],
        [proofKey(digest, "ci"), 1],
        [proofKey(digest, "promotion"), 1],
      ]),
      heads: new Map([
        [tokens.r2Key, 1],
        [model.r2Key, 1],
      ]),
    });
  });

  it("records a release once when two runs import it at the same time", async () => {
    const release = await publishRelease({ notes: "feat(core): overlap" });
    // Both runs have seen the release as new before either records it:
    // each waits at the manifest until the other has reached it too.
    let arrived = 0;
    const { promise: barrier, resolve: bothArrived } =
      Promise.withResolvers<boolean>();
    const store: ImportStore = {
      head: async (key: string) => await env.RELEASES.head(key),
      list: async (options) => await env.RELEASES.list(options),
      get: async (key: string) => {
        if (key === manifestKey(release.id)) {
          arrived += 1;
          if (arrived === 2) {
            bothArrived(true);
          }
          await barrier;
        }
        return await env.RELEASES.get(key);
      },
    };

    const results = await Promise.all([runImport(store), runImport(store)]);

    expect(
      results.map((result) => result.imported.includes(release.id))
    ).toStrictEqual([true, true]);
    await expect(releaseRow(release.id)).resolves.toBeDefined();
    await expect(importEvents(release.id)).resolves.toHaveLength(1);
  });

  it("imports a manifest with top-level fields it doesn't know, held to it as published", async () => {
    const built = await buildRelease({ notes: "feat(core): more fields" });
    const manifestText = `${JSON.stringify(
      {
        ...built.manifest,
        compatibility: { interfaces: { connect: { serves: 3, calls: {} } } },
        platformLimits: { workflowSteps: 1000 },
      },
      null,
      2
    )}\n`;
    await putBlobs(built);
    await putManifest({ ...built, manifestText });

    const result = await runImport();

    expect(result.imported).toContain(built.id);
    await expect(releaseRow(built.id)).resolves.toMatchObject({
      manifestSha256: await sha256OfBytes(
        new TextEncoder().encode(manifestText)
      ),
    });
  });

  it("skips a release until its manifest is written", async () => {
    const release = await buildRelease({ notes: "feat(core): halfway" });
    await putBlobs(release);

    const before = await runImport();

    expect([...before.imported, ...before.failed]).not.toContain(release.id);
    await expect(releaseRow(release.id)).resolves.toBeUndefined();

    await putManifest(release);
    const after = await runImport();

    expect(after.imported).toContain(release.id);
  });

  it("refuses a release whose blob isn't what its manifest says", async () => {
    // Its own module: blobs are shared by content, and this one is replaced.
    const release = await buildRelease({
      notes: "feat(core): tampered",
      core: `export default { tampered: "${crypto.randomUUID()}" };`,
    });
    await putBlobs(release);
    const [module] = release.manifest.workers.core?.modules ?? [];
    if (module === undefined) {
      throw new Error("expected a core module");
    }
    // The same size, so it's the hash that gives it away.
    const original = new TextDecoder().decode(
      release.blobs.get(moduleKey(module.sha256))
    );
    await env.RELEASES.put(moduleKey(module.sha256), sameSizeOther(original));
    await putManifest(release);

    const result = await runImport();

    expect(result.failed).toContain(release.id);
    await expect(releaseRow(release.id)).resolves.toBeUndefined();
    await expect(importEvents(release.id)).resolves.toHaveLength(0);
  });

  it("refuses a release whose static asset isn't what its manifest says, whatever its size", async () => {
    const token = crypto.randomUUID();
    const sameSize = await buildRelease({
      notes: "feat(core): tampered asset",
      assets: { "/index.html": `<html>${token}</html>` },
    });
    const resized = await buildRelease({
      notes: "feat(core): resized asset",
      assets: { "/index.html": `<html>${token} resized</html>` },
    });
    await Promise.all([putBlobs(sameSize), putBlobs(resized)]);
    await env.RELEASES.put(
      assetOf(sameSize),
      `<html>${sameSizeOther(token)}</html>`
    );
    await env.RELEASES.put(assetOf(resized), "<html></html>");
    await Promise.all([putManifest(sameSize), putManifest(resized)]);

    const result = await runImport();

    expect(result.failed).toStrictEqual(
      expect.arrayContaining([sameSize.id, resized.id])
    );
    await expect(releaseRow(sameSize.id)).resolves.toBeUndefined();
    await expect(releaseRow(resized.id)).resolves.toBeUndefined();
  });

  it("imports a release whose model files the bucket holds as CI stores them, never reading them whole", async () => {
    const release = await buildRelease({
      notes: "feat(core): a model",
      modelFiles: { tokens: `tokens ${crypto.randomUUID()}` },
    });
    await putBlobs(release);
    await putManifest(release);
    const { store, reads } = countingStore();

    const result = await runImport(store);

    expect(result.imported).toContain(release.id);
    for (const { r2Key } of release.manifest.modelFiles) {
      expect(reads.get(r2Key)).toBeUndefined();
    }
  });

  it("refuses conflicting sizes for the same model blob after one metadata read", async () => {
    const release = await buildRelease({
      notes: "feat(core): conflicting model sizes",
      modelFiles: { tokens: "shared", vocabulary: "shared" },
    });
    const [, vocabulary] = release.manifest.modelFiles;
    if (vocabulary === undefined) {
      throw new Error("expected a vocabulary");
    }
    vocabulary.size += 1;
    await putBlobs(release);
    await putManifest({
      ...release,
      manifestText: JSON.stringify(release.manifest),
    });
    const { store, heads } = countingStore();

    const result = await runImport(store);

    expect(result.failed).toContain(release.id);
    expect(heads.get(vocabulary.r2Key)).toBe(1);
    await expect(releaseRow(release.id)).resolves.toBeUndefined();
  });

  it("refuses a release whose model file is missing, has other bytes, or was stored without its SHA-256", async () => {
    const tokens = `tokens ${crypto.randomUUID()}`;
    const refused = await Promise.all(
      ["missing", "other bytes", "no checksum"].map(
        async (notes) =>
          await buildRelease({
            notes: `feat(core): ${notes}`,
            modelFiles: { tokens: `${notes} ${tokens}` },
          })
      )
    );
    await Promise.all(refused.map(putBlobs));
    const [missing, other, unchecked] = refused.map(
      ({ manifest }) => manifest.modelFiles[0]?.r2Key ?? ""
    );
    await env.RELEASES.delete(missing ?? "");
    // Other bytes of the same size, stored with their own SHA-256.
    const replaced = sameSizeOther(`other bytes ${tokens}`);
    await env.RELEASES.put(other ?? "", replaced, {
      sha256: await sha256OfBytes(new TextEncoder().encode(replaced)),
    });
    await env.RELEASES.put(unchecked ?? "", `no checksum ${tokens}`);
    await Promise.all(refused.map(putManifest));

    const result = await runImport();

    expect(result.failed).toStrictEqual(
      expect.arrayContaining(refused.map(({ id }) => id))
    );
    for (const { id } of refused) {
      // oxlint-disable-next-line no-await-in-loop -- three releases
      await expect(releaseRow(id)).resolves.toBeUndefined();
    }
  });

  it("refuses a release with a missing blob, and imports it once the blob is there", async () => {
    const release = await buildRelease({
      notes: "feat(core): missing blob",
      // Its own migration: blobs are shared by content, and this one is
      // deleted for a while.
      migrations: {
        "0000_only.sql": `-- ${crypto.randomUUID()}
CREATE TABLE t (id TEXT);`,
      },
    });
    const [key, bytes] =
      [...release.blobs].find(([blobKey]) =>
        blobKey.startsWith("blobs/migrations/")
      ) ?? [];
    if (key === undefined || bytes === undefined) {
      throw new Error("expected a migration");
    }
    await putBlobs(release);
    await env.RELEASES.delete(key);
    await putManifest(release);

    const failed = await runImport();
    expect(failed.failed).toContain(release.id);
    await expect(releaseRow(release.id)).resolves.toBeUndefined();

    await env.RELEASES.put(key, bytes);
    const retried = await runImport(env.RELEASES, { now: inMinutes(6) });
    expect(retried.imported).toContain(release.id);
    await expect(failureRow(release.id)).resolves.toBeUndefined();
  });

  it("waits longer after each failed attempt, and audits each", async () => {
    const broken = nextReleaseId();
    await env.RELEASES.put(manifestKey(broken), "{ not json");
    const { store, reads } = countingStore();
    const attempts = () => reads.get(manifestKey(broken)) ?? 0;

    // Attempts at 0; the first wait is 50 seconds, up to the next run, so
    // again at 1.5; the second is 100 seconds, so again at 4, not at 3.
    const seen: number[] = [];
    for (const minutes of [0, 0.5, 1.5, 3, 4]) {
      // oxlint-disable-next-line no-await-in-loop -- runs in order
      await runImport(store, { now: inMinutes(minutes) });
      seen.push(attempts());
    }
    expect(seen).toStrictEqual([1, 1, 2, 2, 3]);

    await expect(failureRow(broken)).resolves.toMatchObject({ attempts: 3 });
    const events = await eventsFor("release.import_failed", broken);
    expect(events.map((event) => event.detail)).toStrictEqual([
      JSON.stringify({ attempts: 1 }),
      JSON.stringify({ attempts: 2 }),
      JSON.stringify({ attempts: 3 }),
    ]);
  });

  it("tries a bounded number of releases a run, broken ones too, and reaches an older good one while they wait", async () => {
    const good = await publishRelease({ notes: "feat(core): older and good" });
    const broken = Array.from({ length: MAX_RELEASES_PER_RUN + 1 }, () =>
      nextReleaseId()
    );
    await Promise.all(
      broken.map(
        async (id) => await env.RELEASES.put(manifestKey(id), "{ not json")
      )
    );

    const first = await runImport();
    const second = await runImport();

    expect({
      // The newest first, as many as a run tries.
      firstFailed: first.failed,
      firstImported: first.imported.includes(good.id),
      // Those wait for their next attempt: the rest go on.
      secondFailed: second.failed,
      secondImported: second.imported.includes(good.id),
    }).toStrictEqual({
      firstFailed: broken.slice(1).toReversed(),
      firstImported: false,
      secondFailed: broken.slice(0, 1),
      secondImported: true,
    });
  });

  it("refuses a manifest that names another release, or isn't a manifest, for good where trying again can't pass", async () => {
    const release = await publishRelease({ notes: "feat(core): elsewhere" });
    const moved = nextReleaseId();
    await env.RELEASES.put(manifestKey(moved), release.manifestText);
    const garbled = nextReleaseId();
    await env.RELEASES.put(manifestKey(garbled), "{ not json");
    const huge = nextReleaseId();
    await env.RELEASES.put(
      manifestKey(huge),
      `{"padding":"${"x".repeat(MAX_MANIFEST_BYTES)}"}`
    );
    const bom = await buildRelease({ notes: "feat(core): bom" });
    await putBlobs(bom);
    await env.RELEASES.put(manifestKey(bom.id), `\uFEFF${bom.manifestText}`);
    const invalidUtf8 = nextReleaseId();
    await env.RELEASES.put(
      manifestKey(invalidUtf8),
      Uint8Array.from([0x7b, 0xff, 0x7d])
    );

    const result = await runImport();

    // One that can't be read, newer than every release imported, may be in
    // a newer format: tried again.
    const unreadable = [garbled, bom.id, invalidUtf8];
    expect({
      failed: result.failed.filter((id) => unreadable.includes(id)),
      refused: result.refused.toSorted(),
    }).toStrictEqual({
      failed: unreadable.toReversed(),
      refused: [moved, huge].toSorted(),
    });
    const rows = await Promise.all(
      [moved, huge, ...unreadable].map(releaseRow)
    );
    expect(rows.filter((row) => row !== undefined)).toStrictEqual([]);
  });

  it("refuses for good a release trying again can't pass: marked, audited and told once, never tried again", async () => {
    // Published before CI's proofs were needed: its manifest, and no proof.
    const release = await buildRelease({ notes: "feat(core): before proofs" });
    await putBlobs(release);
    await env.RELEASES.put(manifestKey(release.id), release.manifestText);
    await newerPublished();
    const { store, reads } = countingStore();

    const first = await runImport(store);
    const later = await runImport(store, { now: inMinutes(3 * 24 * 60) });
    const refusedEvents = await eventsFor("release.import_refused", release.id);

    expect({
      first: { refused: first.refused, failed: first.failed },
      triedLater: [...later.refused, ...later.failed].includes(release.id),
      reads: reads.get(manifestKey(release.id)),
      row: await refusalOf(release.id),
      refusedEvents: refusedEvents.map((event) => event.detail),
      failedEvents: await eventsFor("release.import_failed", release.id),
      alert: await alertOf(release.id),
    }).toStrictEqual({
      first: { refused: [release.id], failed: [] },
      triedLater: false,
      reads: 1,
      row: { attempts: 1, refused: "proof_missing" },
      refusedEvents: [JSON.stringify({ code: "proof_missing", attempts: 1 })],
      failedEvents: [],
      alert: {
        kind: "import_refused",
        code: "proof_missing",
        pending: "[]",
        told: "[]",
      },
    });
    // Kept, as all releases are.
    await expect(
      env.RELEASES.head(manifestKey(release.id))
    ).resolves.not.toBeNull();
  });

  it("refuses for good, at its next attempt, a release that failed and was told before", async () => {
    const release = await buildRelease({ notes: "feat(core): failing before" });
    await putBlobs(release);
    await env.RELEASES.put(manifestKey(release.id), release.manifestText);
    await newerPublished();
    // As an import before refusals for good left it: failing, retried, told.
    const failedAt = new Date(Date.now() - 2 * 24 * 60 * MINUTE);
    await db.insert(releaseImportFailures).values({
      releaseId: release.id,
      attempts: 7,
      failedAt,
      nextAttemptAt: new Date(Date.now() - MINUTE),
    });
    await db.insert(alerts).values({
      key: `import:${release.id}`,
      failing: true,
      event: JSON.stringify({
        kind: "import_failed",
        releaseId: release.id,
        code: "proof_missing",
        message: "missing",
        retryAt: failedAt.getTime(),
      }),
      changedAt: failedAt,
      pending: "[]",
      attempts: 0,
      told: JSON.stringify(["discord"]),
    });
    await db.insert(alertChannels).values({ channel: "mail", on: true });

    try {
      const result = await runImport();

      expect({
        refused: result.refused.includes(release.id),
        row: await refusalOf(release.id),
        // Told again, as a new state, to the channels switched on now; the
        // channels the failure reached are kept, for a recovery.
        alert: await alertOf(release.id),
      }).toStrictEqual({
        refused: true,
        row: { attempts: 8, refused: "proof_missing" },
        alert: {
          kind: "import_refused",
          code: "proof_missing",
          pending: JSON.stringify(["mail"]),
          told: JSON.stringify(["discord"]),
        },
      });
    } finally {
      await db.delete(alertChannels).where(eq(alertChannels.channel, "mail"));
    }
  });

  it("refuses a release once when two runs refuse it at the same time", async () => {
    const release = await buildRelease({ notes: "feat(core): refused twice" });
    await putBlobs(release);
    await env.RELEASES.put(manifestKey(release.id), release.manifestText);
    await newerPublished();
    // Both runs count their attempt before either refuses it: each waits
    // at the manifest until the other has reached it.
    let arrived = 0;
    const { promise: barrier, resolve: bothArrived } =
      Promise.withResolvers<boolean>();
    const store: ImportStore = {
      head: async (key: string) => await env.RELEASES.head(key),
      list: async (options) => await env.RELEASES.list(options),
      get: async (key: string) => {
        if (key === manifestKey(release.id)) {
          arrived += 1;
          if (arrived === 2) {
            bothArrived(true);
          }
          await barrier;
        }
        return await env.RELEASES.get(key);
      },
    };
    const now = inMinutes(0);

    const runs = await Promise.all([
      runImport(store, { now }),
      runImport(store, { now }),
    ]);
    const { store: later, reads } = countingStore();
    await runImport(later, { now: inMinutes(3 * 24 * 60) });

    const audited = await eventsFor("release.import_refused", release.id);
    const failedEvents = await eventsFor("release.import_failed", release.id);

    expect({
      refusedBy: runs.filter((run) => run.refused.includes(release.id)).length,
      row: await refusalOf(release.id),
      audited: audited.length,
      failedEvents: failedEvents.length,
      alert: await alertOf(release.id),
      readLater: reads.get(manifestKey(release.id)),
    }).toStrictEqual({
      refusedBy: 2,
      row: { attempts: 2, refused: "proof_missing" },
      audited: 1,
      failedEvents: 0,
      alert: {
        kind: "import_refused",
        code: "proof_missing",
        pending: "[]",
        told: "[]",
      },
      readLater: undefined,
    });
  });

  it("passes over a release another run refused for good after this run read what's due", async () => {
    const release = await buildRelease({
      notes: "feat(core): refused meanwhile",
    });
    await putBlobs(release);
    await env.RELEASES.put(manifestKey(release.id), release.manifestText);
    await newerPublished();
    // This run has read what's due, and lists the bucket only once the
    // other run refused it.
    const { promise: listing, resolve: listed } =
      Promise.withResolvers<boolean>();
    const { promise: refusedMeanwhile, resolve: refused } =
      Promise.withResolvers<boolean>();
    const store: ImportStore = {
      head: async (key: string) => await env.RELEASES.head(key),
      list: async (options) => {
        listed(true);
        await refusedMeanwhile;
        return await env.RELEASES.list(options);
      },
      get: async (key: string) => await env.RELEASES.get(key),
    };

    const late = runImport(store);
    await listing;
    const other = await runImport();
    refused(true);
    const result = await late;

    expect({
      other: other.refused.includes(release.id),
      tried: [...result.refused, ...result.failed].includes(release.id),
      row: await refusalOf(release.id),
    }).toStrictEqual({
      other: true,
      tried: false,
      row: { attempts: 1, refused: "proof_missing" },
    });
  });

  it("tries a release refused for good afresh once its manifest is written again, and imports it", async () => {
    // Published without its proofs: refused for good.
    const release = await buildRelease({ notes: "feat(core): unproved" });
    await putBlobs(release);
    await env.RELEASES.put(manifestKey(release.id), release.manifestText);
    await newerPublished();
    const first = await runImport();
    // Built and published again, under its id, as it should have been.
    const again = await buildRelease(
      { notes: "feat(core): published again" },
      release.id
    );
    await putBlobs(again);
    await putManifest(again);

    const next = await runImport();

    expect({
      first: first.refused.includes(release.id),
      imported: next.imported.includes(release.id),
      row: await failureRow(release.id),
    }).toStrictEqual({ first: true, imported: true, row: undefined });
  });

  it("imports a manifest written again while a run refused the one it read, though that refusal lands after", async () => {
    // Published without its proofs; while a run checks them, it's built
    // and published again, under its id, as it should have been.
    const release = await buildRelease({ notes: "feat(core): mid-run" });
    await putBlobs(release);
    await env.RELEASES.put(manifestKey(release.id), release.manifestText);
    await newerPublished();
    const again = await buildRelease(
      { notes: "feat(core): mid-run, again" },
      release.id
    );
    await putBlobs(again);
    const ciProof = proofKey(await manifestSha256Of(release), "ci");
    const store: ImportStore = {
      head: async (key: string) => await env.RELEASES.head(key),
      list: async (options) => await env.RELEASES.list(options),
      get: async (key: string) => {
        if (key === ciProof) {
          await putManifest(again);
        }
        return await env.RELEASES.get(key);
      },
    };

    const stale = await runImport(store);
    const refusedRow = await refusalOf(release.id);
    const next = await runImport();

    expect({
      stale: stale.refused.includes(release.id),
      refusedRow,
      imported: next.imported.includes(release.id),
    }).toStrictEqual({
      stale: true,
      refusedRow: { attempts: 1, refused: "proof_missing" },
      imported: true,
    });
  });

  it("tells a release's refusal again, in its own words, when the manifest written in its place is refused for another reason", async () => {
    const release = await buildRelease({ notes: "feat(core): twice wrong" });
    await putBlobs(release);
    await env.RELEASES.put(manifestKey(release.id), release.manifestText);
    await newerPublished();
    await runImport();
    const told = await alertOf(release.id);
    // Written again, a manifest of another release in its place.
    const other = await publishRelease({ notes: "feat(core): the other" });
    await env.RELEASES.put(manifestKey(release.id), other.manifestText);

    const next = await runImport();

    expect({
      told: told.code,
      refused: next.refused.includes(release.id),
      row: await refusalOf(release.id),
      retold: await alertOf(release.id),
    }).toStrictEqual({
      told: "proof_missing",
      refused: true,
      row: { attempts: 1, refused: "manifest_other_release" },
      retold: {
        kind: "import_refused",
        code: "manifest_other_release",
        pending: "[]",
        told: "[]",
      },
    });
  });

  it("tries again a manifest it can't read while it's the newest release, and refuses it for good once a newer one imported", async () => {
    const unreadable = nextReleaseId();
    await env.RELEASES.put(manifestKey(unreadable), "{ not json");

    const first = await runImport();
    const newer = await publishRelease({
      notes: "feat(core): newer, readable",
    });
    const next = await runImport(env.RELEASES, { now: inMinutes(2) });

    expect({
      first: first.failed.includes(unreadable),
      imported: next.imported.includes(newer.id),
      refused: next.refused.includes(unreadable),
      row: await refusalOf(unreadable),
    }).toStrictEqual({
      first: true,
      imported: true,
      refused: true,
      row: { attempts: 2, refused: "manifest_unreadable" },
    });
  });

  it("imports the newest releases first, the rest on the next run", async () => {
    const published = [];
    for (let count = 0; count <= MAX_RELEASES_PER_RUN; count += 1) {
      // oxlint-disable-next-line no-await-in-loop -- in order, oldest first
      published.push(await publishRelease({ notes: `feat(core): ${count}` }));
    }
    const [oldest, ...newest] = published.map((release) => release.id);

    const first = await runImport();

    expect(first.imported).toStrictEqual(newest.toReversed());
    await expect(releaseRow(oldest ?? "")).resolves.toBeUndefined();

    const second = await runImport();

    expect(second.imported).toContain(oldest);
  });

  it("takes the newest release by year, month and N as numbers, never as text", async () => {
    // A month after every other release in the file's bucket.
    const month = new Date(Date.UTC(2099, 11, 15));
    const ids: string[] = [];
    for (let n = 1; n <= 10; n += 1) {
      ids.push(nextPublishedId(ids, month));
    }
    const [ninth = "", tenth = ""] = ids.slice(-2);
    for (const id of [ninth, tenth]) {
      // oxlint-disable-next-line no-await-in-loop -- in order, oldest first
      const release = await buildRelease({ notes: `feat(core): ${id}` }, id);
      // oxlint-disable-next-line no-await-in-loop -- in order, oldest first
      await putBlobs(release);
      // oxlint-disable-next-line no-await-in-loop -- in order, oldest first
      await putManifest(release);
    }

    const result = await runImport();

    expect(result.imported.slice(0, 2)).toStrictEqual([tenth, ninth]);
  });

  it("counts two runs' failures of the same release at once as two attempts", async () => {
    // Its blobs not uploaded (yet): tried again.
    const release = await buildRelease({
      notes: "feat(core): blobs not there",
      core: `export default { missing: "${crypto.randomUUID()}" };`,
    });
    await putManifest(release);
    const broken = release.id;
    // Both runs have seen the release as due before either records its
    // failure: each waits at the manifest until the other has reached it.
    let arrived = 0;
    const { promise: barrier, resolve: bothArrived } =
      Promise.withResolvers<boolean>();
    const store: ImportStore = {
      head: async (key: string) => await env.RELEASES.head(key),
      list: async (options) => await env.RELEASES.list(options),
      get: async (key: string) => {
        if (key === manifestKey(broken)) {
          arrived += 1;
          if (arrived === 2) {
            bothArrived(true);
          }
          await barrier;
        }
        return await env.RELEASES.get(key);
      },
    };
    const now = inMinutes(0);

    await Promise.all([runImport(store, { now }), runImport(store, { now })]);

    // The second attempt's wait is 100 seconds.
    await expect(failureRow(broken)).resolves.toMatchObject({
      attempts: 2,
      nextAttemptAt: new Date(now.getTime() + 100 * 1000),
    });
    const events = await eventsFor("release.import_failed", broken);
    const details = events.map((event) => event.detail ?? "");
    expect(details.toSorted((a, b) => a.localeCompare(b))).toStrictEqual([
      JSON.stringify({ attempts: 1 }),
      JSON.stringify({ attempts: 2 }),
    ]);
  });

  it("refuses a release naming more blobs than it may, before reading them", async () => {
    const token = crypto.randomUUID();
    // Its manifest alone: none of its blobs is read.
    const release = await buildRelease({
      notes: "feat(core): too many blobs",
      assets: Object.fromEntries(
        Array.from({ length: MAX_BLOBS_PER_RELEASE + 1 }, (_, index) => [
          `/asset-${index}.txt`,
          `${token} ${index}`,
        ])
      ),
    });
    await putManifest(release);
    const { store, reads } = countingStore();

    const result = await runImport(store);

    expect(result.refused).toContain(release.id);
    expect(
      [...reads.keys()].filter((key) => key.startsWith("blobs/"))
    ).toStrictEqual([]);
  });

  it("stops a run in a release its requests don't cover, and imports it next run", async () => {
    // Each release costs a third of a run's requests to R2 and a little
    // more, read whole or by heads alike: a run has room for two.
    const assetCount = Math.floor(MAX_REQUESTS_PER_RUN / 3);
    const token = crypto.randomUUID();
    const assets = Object.fromEntries(
      Array.from({ length: assetCount }, (_, index) => [
        `/asset-${index}.txt`,
        `${token} ${index}`,
      ])
    );
    // Ids are handed out in call order: oldest first.
    const built = await Promise.all(
      [0, 1, 2].map(
        async (count) =>
          await buildRelease({ notes: `feat(core): big ${count}`, assets })
      )
    );
    // Blobs are content-addressed, so the three share their assets: each is
    // stored once, not three times, which keeps the test well inside its
    // timeout on a loaded machine.
    const blobs = new Map(built.flatMap((release) => [...release.blobs]));
    await putBlobs({ blobs });
    await Promise.all(
      built.map(async (release) => {
        await putManifest(release);
      })
    );
    const [oldest, middle, newest] = built.map((release) => release.id);

    const first = await runImport();
    const second = await runImport();

    expect(first.imported).toStrictEqual([newest, middle]);
    expect(second.imported).toContain(oldest);
  });

  it("reads every blob of a release again when the manifest of the release imported before it changed in the bucket since", async () => {
    const token = crypto.randomUUID();
    const assets = Object.fromEntries(
      Array.from({ length: 5 }, (_, index) => [
        `/shared-${index}.txt`,
        `${token} ${index}`,
      ])
    );
    const first = await publishRelease({
      notes: "feat(core): before its manifest changed",
      assets,
    });
    await runImport();
    // Rewritten since its import, naming the same blobs: never trusted.
    await env.RELEASES.put(
      manifestKey(first.id),
      JSON.stringify({ ...first.manifest, notes: "feat(core): rewritten" })
    );
    const second = await publishRelease({
      notes: "feat(core): after it",
      assets,
    });
    const { store, reads } = countingStore();

    const result = await runImport(store);

    // Most of its blobs the first's, as a merge leaves them.
    const shared = [...second.blobs.keys()].filter((key) =>
      first.blobs.has(key)
    );
    expect(shared.length).toBeGreaterThan(0);
    expect({
      imported: result.imported.includes(second.id),
      // Each read whole: nothing checked before counts.
      readWhole: [...second.blobs.keys()].every(
        (key) => (reads.get(key) ?? 0) === 1
      ),
    }).toStrictEqual({ imported: true, readWhole: true });
  });

  it("imports a release in one run, and one sharing most of its blobs by reading only its new ones", async () => {
    // Some release imported before them, whatever ran before this.
    await publishRelease({ notes: "feat(core): before the two" });
    await runImport();
    const token = crypto.randomUUID();
    const first = await publishRelease({
      notes: "feat(core): first of two",
      assets: largeAssets(token),
    });
    const { store, reads, heads } = countingStore();

    const firstRun = await runImport(store);
    const firstReads = allReads(reads);
    const firstHeads = allReads(heads);
    // As a merge changes it: 76 of its blobs new, as main's last did.
    const second = await publishRelease({
      notes: "feat(core): second of two",
      assets: largeAssets(token, { other: crypto.randomUUID(), others: 76 }),
    });
    const fresh = [...second.blobs.keys()].filter(
      (key) => !first.blobs.has(key)
    );
    const secondRun = await runImport(store);

    expect({
      blobs: first.blobs.size,
      firstImported: firstRun.imported.includes(first.id),
      // Its manifest, its two proofs and each blob, read once: nothing
      // imported holds them; and the manifest of the release imported
      // before it.
      firstRequests: firstReads + firstHeads,
      secondImported: secondRun.imported.includes(second.id),
      fresh: fresh.length,
      // Its manifest and its two proofs, the first's manifest, and its new
      // blobs read; the rest by their heads alone.
      secondReads: allReads(reads) - firstReads,
      freshReadOnce: fresh.every((key) => reads.get(key) === 1),
      secondHeads: allReads(heads) - firstHeads,
    }).toStrictEqual({
      blobs: 1154,
      firstImported: true,
      firstRequests: 1158,
      secondImported: true,
      fresh: 76,
      secondReads: 80,
      freshReadOnce: true,
      secondHeads: 1154 - 76,
    });
    expect(firstReads + firstHeads).toBeLessThanOrEqual(MAX_REQUESTS_PER_RUN);
    await expect(importEvents(second.id)).resolves.toHaveLength(1);
  });

  it("refuses a release whose blob an imported release names but the bucket no longer holds as it was", async () => {
    const token = crypto.randomUUID();
    const imported = await publishRelease({
      notes: "feat(core): imported",
      core: `export default { shared: "${token}" };`,
      assets: { "/a.txt": `a ${token}`, "/b.txt": `b ${token}` },
    });
    await runImport();
    const [gone, resized] = Object.values(imported.manifest.assets).map(
      ({ r2Key }) => r2Key
    );
    const [module] = imported.manifest.workers.core?.modules ?? [];
    if (gone === undefined || resized === undefined || module === undefined) {
      throw new Error("expected two assets and a core module");
    }
    // Each later release shares one blob of the imported release that the
    // bucket then changes (the deleted file, the resized file, the core
    // module), with a core module and a static file of its own besides,
    // all stored as CI stores them; the bucket changes after.
    const shared = `export default { shared: "${token}" };`;
    const specs: [string, Record<string, string>, string | undefined][] = [
      ["missing", { "/a.txt": `a ${token}` }, undefined],
      ["other size", { "/b.txt": `b ${token}` }, undefined],
      ["other hash", {}, shared],
    ];
    const sharing = await Promise.all(
      specs.map(async ([notes, assets, core]) => {
        const release = await buildRelease({
          notes: `feat(core): ${notes}`,
          core: core ?? `export default { own: "${notes} ${token}" };`,
          assets: { ...assets, "/own.txt": `${notes} ${token}` },
        });
        await putBlobs(release);
        return release;
      })
    );
    const [missing, otherSize, otherHash] = sharing;
    if (
      missing === undefined ||
      otherSize === undefined ||
      otherHash === undefined
    ) {
      throw new Error("expected three releases");
    }
    await env.RELEASES.delete(gone);
    await env.RELEASES.put(resized, `b ${token} and more`);
    // Other bytes of the same size, stored with their own SHA-256.
    const replaced = sameSizeOther(
      new TextDecoder().decode(imported.blobs.get(module.r2Key))
    );
    await env.RELEASES.put(module.r2Key, replaced, {
      sha256: await sha256OfBytes(new TextEncoder().encode(replaced)),
    });
    await Promise.all(sharing.map(putManifest));
    const { store, reads } = countingStore();

    const result = await runImport(store);

    const refused = [missing.id, otherSize.id, otherHash.id];
    expect({
      failed: refused.every((id) => result.failed.includes(id)),
      saved: await Promise.all(refused.map(releaseRow)),
      // Found out by its head: never read.
      moduleRead: reads.get(module.r2Key),
    }).toStrictEqual({
      failed: true,
      saved: [undefined, undefined, undefined],
      moduleRead: undefined,
    });
  });

  it("reads a blob the imported release checked again where another manifest serves it under another extension", async () => {
    const token = crypto.randomUUID();
    const imported = await publishRelease({
      notes: "feat(core): served as script",
      assets: { "/a.js": `a ${token}` },
    });
    await runImport();
    const [key] = Object.keys(imported.manifest.assets).map(assetKey);
    // The same blob, at the same key and size, now said to be a stylesheet:
    // its content key takes the extension, so it isn't one.
    const renamed = nextReleaseId();
    await putManifest({
      ...imported,
      id: renamed,
      manifestText: imported.manifestText
        .replace(`"releaseId": "${imported.id}"`, `"releaseId": "${renamed}"`)
        .replace('"/a.js"', '"/a.css"'),
    });
    const { store, reads } = countingStore();

    const result = await runImport(store);

    expect({
      failed: result.failed.includes(renamed),
      read: reads.get(key ?? ""),
    }).toStrictEqual({ failed: true, read: 1 });
  });

  it("tries a read R2 fails again, and imports the release in the same run", async () => {
    const release = await largeRelease("feat(core): a read fails twice");
    const [, key] = blobsOf(release.manifest).map((blob) => blob.key);
    if (key === undefined) {
      throw new Error("expected blobs");
    }
    const { store, reads } = countingStore({ key, times: 2 });

    const result = await runImport(store);

    expect({
      imported: result.imported.includes(release.id),
      reads: reads.get(key),
      failure: await failureRow(release.id),
    }).toStrictEqual({ imported: true, reads: 3, failure: undefined });
  });

  it("fails a release whose read R2 keeps failing, audited, and goes on from that blob at its next attempt", async () => {
    const release = await largeRelease("feat(core): a read keeps failing");
    const order = blobsOf(release.manifest).map((blob) => blob.key);
    const at = 600;
    const key = order[at] ?? "";
    const failing = { key, times: Number.POSITIVE_INFINITY };
    const { store, reads } = countingStore(failing);

    const first = await runImport(store);
    const triedFirst = reads.get(key);
    const audited = await eventsFor("release.import_failed", release.id);
    failing.times = 0;
    const second = await runImport(store, { now: inMinutes(2) });

    expect({
      failed: first.failed.includes(release.id),
      audited: audited.map((event) => event.detail),
      // Tried once and again after each of its waits.
      triedFirst,
      imported: second.imported.includes(release.id),
      // Every blob before it checked once, over both attempts.
      beforeOnce: order.slice(0, at).every((each) => reads.get(each) === 1),
      itAgain: reads.get(key),
      saved: (await releaseRow(release.id)) !== undefined,
    }).toStrictEqual({
      failed: true,
      audited: [JSON.stringify({ attempts: 1 })],
      triedFirst: 4,
      imported: true,
      beforeOnce: true,
      itAgain: 5,
      saved: true,
    });
  });

  it("leaves nothing of an attempt behind once a run beside it imported the release", async () => {
    const release = await largeRelease("feat(core): imported beside");
    // In its second batch, so the first batch's progress is on record.
    const key = blobsOf(release.manifest).map((blob) => blob.key)[300] ?? "";
    const { promise: reached, resolve: reach } =
      Promise.withResolvers<boolean>();
    const { promise: importedBeside, resolve: imported } =
      Promise.withResolvers<boolean>();
    // R2 fails the slow run at that blob, each time, once the other run
    // imported the release.
    const slow: ImportStore = {
      list: async (options) => await env.RELEASES.list(options),
      head: async (blob: string) => await env.RELEASES.head(blob),
      get: async (blob: string) => {
        if (blob.startsWith("blobs/")) {
          reach(true);
        }
        if (blob === key) {
          await importedBeside;
          throw new Error(
            "We encountered an internal error. Please try again."
          );
        }
        return await env.RELEASES.get(blob);
      },
    };

    const slowRun = runImport(slow);
    await reached;
    // Past the slow run's attempt, which makes the next wait.
    const besideRun = await runImport(env.RELEASES, { now: inMinutes(2) });
    imported(true);
    const slowResult = await slowRun;
    const [failure, progress, failedEvents, imports] = await Promise.all([
      failureRow(release.id),
      progressRow(release.id),
      eventsFor("release.import_failed", release.id),
      importEvents(release.id),
    ]);

    expect({
      beside: besideRun.imported.includes(release.id),
      slowFailed: slowResult.failed.includes(release.id),
      failure,
      progress,
      failedEvents: failedEvents.length,
      imports: imports.length,
    }).toStrictEqual({
      beside: true,
      slowFailed: true,
      failure: undefined,
      progress: undefined,
      failedEvents: 0,
      imports: 1,
    });
  });

  it("goes on from the batches a run that died recorded, once its attempt's wait is over", async () => {
    const release = await largeRelease("feat(core): a run dies");
    const order = blobsOf(release.manifest).map((blob) => blob.key);
    const key = order[600] ?? "";
    const { store, reads } = countingStore();
    // The run dies at that blob, never answered: nothing after it runs.
    const { promise: never } = Promise.withResolvers<never>();
    const dying: ImportStore = {
      ...store,
      get: async (blob: string) =>
        blob === key ? await never : await store.get(blob),
    };

    void runImport(dying);
    await vi.waitFor(
      async () => {
        const progress = await progressRow(release.id);
        expect(progress?.verifiedBlobs).toBe(500);
      },
      { timeout: 20_000, interval: 50 }
    );
    const atOnce = await runImport(store);
    const waiting = await failureRow(release.id);
    const later = await runImport(store, { now: inMinutes(2) });

    expect({
      // Its attempt counted before the run died: the next waits.
      triedAtOnce: atOnce.imported.includes(release.id),
      attempts: waiting?.attempts,
      imported: later.imported.includes(release.id),
      // The two batches on record aren't read again.
      recordedOnce: order.slice(0, 500).every((each) => reads.get(each) === 1),
    }).toStrictEqual({
      triedAtOnce: false,
      attempts: 1,
      imported: true,
      recordedOnce: true,
    });
  });

  it("checks a release from its first blob again once its manifest was replaced after a failed attempt", async () => {
    const assets = largeAssets(crypto.randomUUID());
    const release = await publishRelease({
      notes: "feat(core): before",
      assets,
    });
    const order = blobsOf(release.manifest).map((blob) => blob.key);
    // Its last static file: blobs no other release names.
    const last = order.findLast((key) => key.startsWith("blobs/assets/"));
    const failing = { key: last ?? "", times: Number.POSITIVE_INFINITY };
    const { store, reads } = countingStore(failing);
    const first = await runImport(store);
    // The blobs the first attempt checked, before the manifest changed.
    const checked = order.filter((key) => reads.get(key) === 1);
    failing.times = 0;
    // Another manifest under the same id: the same blobs, another note.
    const replaced = await buildRelease(
      { notes: "feat(core): after", assets },
      release.id
    );
    await putManifest(replaced);

    const second = await runImport(store, { now: inMinutes(2) });
    const row = await releaseRow(release.id);

    expect({
      first: first.failed.includes(release.id),
      checkedSome: checked.length > 0,
      // Each read again: checked from the start.
      readAgain: checked.every((key) => reads.get(key) === 2),
      second: second.imported.includes(release.id),
      note: row?.notes.includes("feat(core): after"),
    }).toStrictEqual({
      first: true,
      checkedSome: true,
      readAgain: true,
      second: true,
      note: true,
    });
  });

  it("imports the releases after one that doesn't verify", async () => {
    const broken = await buildRelease({
      notes: "feat(core): broken, before",
      core: `export default { broken: "${crypto.randomUUID()}" };`,
    });
    await putBlobs(broken);
    const [module] = broken.manifest.workers.core?.modules ?? [];
    if (module === undefined) {
      throw new Error("expected a core module");
    }
    await env.RELEASES.put(module.r2Key, "not the module");
    await putManifest(broken);
    const next = await publishRelease({ notes: "feat(core): after broken" });

    const first = await runImport();
    const later = await publishRelease({ notes: "feat(core): later still" });
    const second = await runImport();

    expect({
      next: first.imported.includes(next.id),
      broken: first.failed.includes(broken.id),
      later: second.imported.includes(later.id),
    }).toStrictEqual({ next: true, broken: true, later: true });
    await expect(
      eventsFor("release.import_failed", broken.id)
    ).resolves.toHaveLength(1);
  });

  it("reads the whole listing, a page at a time", async () => {
    const release = await publishRelease({ notes: "feat(core): paged" });
    const pages: string[] = [];
    // The real bucket, one release per page.
    const store: ImportStore = {
      head: async (key: string) => await env.RELEASES.head(key),
      get: async (key: string) => await env.RELEASES.get(key),
      list: async (options) => {
        const page = await env.RELEASES.list({ ...options, limit: 1 });
        pages.push(page.objects.map((object) => object.key).join(","));
        return page;
      },
    };

    const result = await runImport(store);

    expect(pages.length).toBeGreaterThan(1);
    expect(result.imported).toContain(release.id);
  });

  it("takes a release to Edge as it saves it, even when the run dies right after", async () => {
    const release = await publishRelease({ notes: "feat(core): then dies" });
    await db.delete(channels);
    // The bucket as far as this run sees it: only this release.
    const store: ImportStore = {
      head: async (key: string) => await env.RELEASES.head(key),
      list: async (options) => {
        const page = await env.RELEASES.list(options);
        return {
          ...page,
          objects: page.objects.filter(
            (object) => object.key === manifestKey(release.id)
          ),
        };
      },
      get: async (key: string) => await env.RELEASES.get(key),
    };
    // The run dies once the batch that saves the release has landed:
    // nothing after it runs.
    let dead = false;
    const dying = new Proxy(env.DB, {
      get: (target, property) => {
        if (dead) {
          throw new Error("The run died");
        }
        const value: unknown = Reflect.get(target, property);
        if (property === "batch") {
          return async (statements: D1PreparedStatement[]) => {
            const results = await target.batch(statements);
            dead = (await releaseRow(release.id)) !== undefined;
            return results;
          };
        }
        return typeof value === "function"
          ? (...args: unknown[]): unknown => Reflect.apply(value, target, args)
          : value;
      },
    });

    const died = await importReleases(store, adminDatabase(dying), "production")
      .then(() => false)
      .catch(() => true);

    const { edge } = await channelReleases(db);
    const promoted = await eventsFor("channel.promote", release.id);

    expect({
      died,
      saved: (await releaseRow(release.id)) !== undefined,
      edge,
      promoted: promoted.length,
    }).toStrictEqual({
      died: true,
      saved: true,
      edge: release.id,
      promoted: 1,
    });
  });

  it("runs on the admin's cron, every minute and on its five-minute tick", async () => {
    const minute = await publishRelease({ notes: "feat(core): minute" });
    await worker.scheduled(cronAt(1), env);
    const tick = await publishRelease({ notes: "feat(core): tick" });
    await worker.scheduled(cronAt(5), env);

    await expect(releaseRow(minute.id)).resolves.toBeDefined();
    await expect(releaseRow(tick.id)).resolves.toBeDefined();
  });
});
