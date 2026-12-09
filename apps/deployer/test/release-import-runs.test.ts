import { manifestKey } from "@grasp-os/shared/release";
import {
  createExecutionContext,
  createMessageBatch,
  createScheduledController,
  getQueueResult,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vite-plus/test";

import { act, adminDatabase } from "../src/db/act.ts";
import {
  auditEvents,
  clientProvisions,
  clients,
  leases,
  releaseImportFailures,
  releaseImportProgress,
  releases,
  rollouts,
} from "../src/db/schema.ts";
import { needsAttentionAction } from "../src/hosting/attention.ts";
import worker from "../src/index.ts";
import { releaseToEdge } from "./edge.ts";
import { mockGitHub } from "./github.ts";
import { release as builtRelease, staff } from "./hosting.ts";
import {
  buildRelease,
  nextReleaseId,
  publishRelease,
  putBlobs,
  putManifest,
  recordImported,
} from "./releases.ts";

// What starts an import, as the deployer runs it (src/index.ts): its cron
// every minute, the rest of its tick every fifth, and R2's word of a new
// manifest on its queue; one import at a time.

mockGitHub();

const db = adminDatabase(env.DB);

/**
 * A release imported and taken to Edge, as an import leaves it, that no
 * organization follows: its rollout runs until a rollout pass counts it,
 * which finds it done.
 */
const onEdge = async (): Promise<string> => {
  const manifest = await builtRelease();
  await recordImported(manifest);
  await releaseToEdge(env, [manifest.releaseId]);
  return manifest.releaseId;
};

/** How the rollout of `releaseId` stands: done once a rollout pass ran. */
const rolloutOf = async (releaseId: string) => {
  const rollout = await db
    .select({ status: rollouts.status })
    .from(rollouts)
    .where(eq(rollouts.releaseId, releaseId))
    .get();
  return rollout?.status;
};

/**
 * A client being provisioned whose operation stopped for something a
 * person must look at first: provisioning's job, when it runs, records
 * that it needs a look (src/hosting/reconcile.ts).
 */
const stoppedForAPerson = async (): Promise<string> => {
  const releaseId = await onEdge();
  const clientId = `client-${crypto.randomUUID().slice(0, 8)}`;
  const now = new Date();
  await act(
    db,
    staff,
    [
      db.insert(clients).values({
        id: clientId,
        name: `Acme ${clientId}`,
        status: "provisioning",
        createdBy: staff.email,
        createdAt: now,
        updatedAt: now,
      }),
    ],
    { action: "client.create", clientId }
  );
  await db.insert(clientProvisions).values({
    id: crypto.randomUUID(),
    clientId,
    releaseId,
    status: "failed",
    step: "resources",
    error: "foreign_resource",
    startedBy: staff.email,
    createdAt: now,
    updatedAt: now,
  });
  return clientId;
};

/** Whether client `clientId` was recorded as needing a person's look. */
const needsALook = async (clientId: string): Promise<boolean> => {
  const events = await db
    .select({ id: auditEvents.id })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.action, needsAttentionAction),
        eq(auditEvents.clientId, clientId)
      )
    );
  return events.length > 0;
};

/**
 * Which of the tick's jobs ran, by what each did: the rollout pass counted
 * `releaseId`'s rollout, and provisioning's job looked at `clientId`.
 */
const jobsRan = async (releaseId: string, clientId: string) => ({
  pass: (await rolloutOf(releaseId)) === "done",
  provisioning: await needsALook(clientId),
});

/** The admin's every-minute cron, at minute `minute` of an hour: every fifth its tick. */
const cronAt = (minute: number) =>
  createScheduledController({
    cron: "* * * * *",
    scheduledTime: Date.UTC(2026, 10, 27, 12, minute),
  });

/** What R2 says on the admin's queue when `key` is written. */
const written = (key: string) =>
  createMessageBatch("grasp-release-manifests", [
    {
      id: crypto.randomUUID(),
      timestamp: new Date(),
      attempts: 1,
      body: {
        account: "account",
        action: "PutObject",
        bucket: "grasp-releases",
        object: { key, size: 1, eTag: "etag" },
        eventTime: new Date().toISOString(),
      },
    },
  ]);

const eventsFor = async (action: string, id: string) =>
  await db
    .select()
    .from(auditEvents)
    .where(and(eq(auditEvents.action, action), eq(auditEvents.target, id)));

/** What an import of release `id` left: its row, its events, and anything of its attempts. */
const traceOf = async (id: string) => {
  const [saved, imports, promotions, failedEvents, failureRows, progressRows] =
    await Promise.all([
      db.select().from(releases).where(eq(releases.id, id)),
      eventsFor("release.import", id),
      eventsFor("channel.promote", id),
      eventsFor("release.import_failed", id),
      db
        .select()
        .from(releaseImportFailures)
        .where(eq(releaseImportFailures.releaseId, id)),
      db
        .select()
        .from(releaseImportProgress)
        .where(eq(releaseImportProgress.releaseId, id)),
    ]);
  return {
    saved: saved.length,
    imports: imports.length,
    promotions: promotions.length,
    failedEvents: failedEvents.length,
    failureRows: failureRows.length,
    progressRows: progressRows.length,
  };
};

/** Keeps the failures the admin logs out of the test output. */
const quietly = async <T>(run: () => Promise<T>): Promise<T> => {
  const errors = vi.spyOn(console, "error").mockImplementation(() => {
    // Logged; the tests read the state instead.
  });
  try {
    return await run();
  } finally {
    errors.mockRestore();
  }
};

const holdUntil = async (expiresAt: Date) => {
  await db
    .insert(leases)
    .values({ id: "releases", holder: "another run", expiresAt })
    .onConflictDoUpdate({ target: leases.id, set: { expiresAt } });
};

describe("what starts an import", () => {
  it("runs the rollout pass every minute, and provisioning on the fifth minute only", async () => {
    const clientId = await stoppedForAPerson();
    const first = await onEdge();
    await quietly(async () => {
      await worker.scheduled(cronAt(1), env);
    });
    const between = await jobsRan(first, clientId);
    const second = await onEdge();
    await quietly(async () => {
      await worker.scheduled(cronAt(5), env);
    });
    const onTick = await jobsRan(second, clientId);

    expect({ between, onTick }).toStrictEqual({
      between: { pass: true, provisioning: false },
      onTick: { pass: true, provisioning: true },
    });
  });

  it("imports nothing while another run holds the import, and takes over a hold that expired", async () => {
    const release = await publishRelease({ notes: "feat(core): held" });

    await holdUntil(new Date(Date.now() + 60_000));
    const clientId = await stoppedForAPerson();
    const onEdgeAlready = await onEdge();
    await quietly(async () => {
      await worker.scheduled(cronAt(5), env);
      await worker.queue(written(manifestKey(release.id)), env);
    });
    const whileHeld = await traceOf(release.id);
    const jobs = await jobsRan(onEdgeAlready, clientId);
    // A run that died holding it, its hold expired.
    await holdUntil(new Date(Date.now() - 1000));
    await quietly(async () => {
      await worker.scheduled(cronAt(1), env);
    });
    const afterExpiry = await traceOf(release.id);

    expect({
      whileHeld: whileHeld.saved,
      jobs,
      afterExpiry: afterExpiry.saved,
    }).toStrictEqual({
      whileHeld: 0,
      // The rest of the tick runs all the same.
      jobs: { pass: true, provisioning: true },
      afterExpiry: 1,
    });
  });

  it("imports, promotes and deploys a release once when R2's word and two cron runs come at once", async () => {
    const release = await publishRelease({ notes: "feat(core): at once" });

    await quietly(async () => {
      await Promise.all([
        worker.queue(written(manifestKey(release.id)), env),
        worker.scheduled(cronAt(1), env),
        worker.scheduled(cronAt(1), env),
      ]);
    });

    expect({
      ...(await traceOf(release.id)),
      // However many of them got the pass's lease, one at a time: Edge's
      // rollout of it, which no organization follows, counted done.
      passed: (await rolloutOf(release.id)) === "done",
    }).toStrictEqual({
      saved: 1,
      imports: 1,
      promotions: 1,
      failedEvents: 0,
      failureRows: 0,
      progressRows: 0,
      passed: true,
    });
  });

  it("imports and promotes a release once when R2's word comes beside the tick", async () => {
    const release = await publishRelease({ notes: "feat(core): beside" });

    await quietly(async () => {
      await Promise.all([
        worker.queue(written(manifestKey(release.id)), env),
        worker.scheduled(cronAt(5), env),
      ]);
    });

    await expect(traceOf(release.id)).resolves.toStrictEqual({
      saved: 1,
      imports: 1,
      promotions: 1,
      failedEvents: 0,
      failureRows: 0,
      progressRows: 0,
    });
  });

  it("tries a release refused for good again once R2 says its manifest was written again, and imports it", async () => {
    // Published before its proofs: refused for good.
    const release = await buildRelease({ notes: "feat(core): again" });
    await putBlobs(release);
    await env.RELEASES.put(manifestKey(release.id), release.manifestText);
    await quietly(async () => {
      await worker.queue(written(manifestKey(release.id)), env);
    });
    const refused = await db
      .select({ refused: releaseImportFailures.refused })
      .from(releaseImportFailures)
      .where(eq(releaseImportFailures.releaseId, release.id));
    // Its proofs put right, then its manifest written again: the cron
    // alone doesn't try it, R2's word does.
    await putManifest(release);
    // Long past the wait after its attempt.
    await db
      .update(releaseImportFailures)
      .set({ nextAttemptAt: new Date(0) })
      .where(eq(releaseImportFailures.releaseId, release.id));
    await quietly(async () => {
      await worker.scheduled(cronAt(1), env);
    });
    const byCron = await traceOf(release.id);
    await quietly(async () => {
      await worker.queue(written(manifestKey(release.id)), env);
    });
    const again = await traceOf(release.id);

    expect({ refused, byCron: byCron.saved, again: again.saved }).toStrictEqual(
      {
        refused: [{ refused: "proof_missing" }],
        byCron: 0,
        again: 1,
      }
    );
  });

  it("imports what the bucket holds when R2 says a manifest was written, whatever its message names", async () => {
    const release = await publishRelease({ notes: "feat(core): told" });
    const unpublished = nextReleaseId();
    const batch = written(manifestKey(unpublished));

    await quietly(async () => {
      await worker.queue(batch, env);
    });
    const { outcome, retryBatch } = await getQueueResult(
      batch,
      createExecutionContext()
    );

    const [published, named] = await Promise.all([
      traceOf(release.id),
      traceOf(unpublished),
    ]);

    expect({
      imported: published.saved,
      named: named.saved,
      // Acknowledged: nothing of it is retried.
      outcome,
      retried: retryBatch.retry,
    }).toStrictEqual({ imported: 1, named: 0, outcome: "ok", retried: false });
  });
});
